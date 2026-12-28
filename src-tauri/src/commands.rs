//! The commands the UI can invoke. They validate input, then hand off to the library, index and
//! store. Anything that touches the disk runs off the main thread.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::aura::Palette;
use crate::cards::{self, ElsewhereBook};
use crate::catalog::{self, FreeBook};
use crate::covers;
use crate::dictionary::{DictionaryInfo, LookedUp};
use crate::error::{Error, Result};
use crate::fsutil::{self, now_ms};
use crate::index::{BookEntry, BookMetadata, CoverEdit};
use crate::library::{fingerprint, formats};
use crate::lookup::{self, Candidate, FoundDetails};
use crate::settings::clean_device_name;
use crate::state::{AppState, events};
use crate::store::model::{
    self, Annotation, BookRecord, COVER_FIELD, Profile, Progress, Reading, Resurfaced, Session,
    Shelf, Stamped, YearlyGoal,
};
use crate::store::{DevicePosition, Store, readings};
use crate::sync::{SyncStatus, WantedBook, parcels};

/// Runs blocking work on the blocking thread pool.
async fn blocking<T: Send + 'static>(
    app: &AppHandle,
    work: impl FnOnce(&AppState) -> Result<T> + Send + 'static,
) -> Result<T> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || work(&app.state::<AppState>()))
        .await
        .map_err(|e| Error::invalid(format!("background task failed: {e}")))?
}

fn check_fingerprint(fp: &str) -> Result<()> {
    if fingerprint::is_valid(fp) {
        Ok(())
    } else {
        Err(Error::invalid("invalid book id"))
    }
}

/// A timestamp strictly after `previous`, so a change always wins over the value it replaces
/// even if two changes happen within the same millisecond.
fn stamp_after(previous: Option<i64>) -> i64 {
    now_ms().max(previous.map_or(i64::MIN, |p| p.saturating_add(1)))
}

// -- App ---------------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: String,
    device_id: String,
    device_name: String,
    library_root: Option<String>,
    /// The configured folder when it couldn't be opened (an unplugged drive, say).
    missing_library_root: Option<String>,
    preferences: Value,
    platform: &'static str,
}

fn app_info(app: &AppHandle, state: &AppState) -> AppInfo {
    let settings = state.settings();
    let library_root = state
        .library()
        .ok()
        .map(|l| l.root.to_string_lossy().into_owned());
    let missing_library_root = match (&library_root, &settings.library_root) {
        (None, Some(configured)) => Some(configured.to_string_lossy().into_owned()),
        _ => None,
    };
    AppInfo {
        version: app.package_info().version.to_string(),
        device_id: settings.device_id.clone(),
        device_name: settings.device_name.clone(),
        library_root,
        missing_library_root,
        preferences: Value::Object(settings.preferences.clone()),
        platform: std::env::consts::OS,
    }
}

#[tauri::command]
pub async fn get_app_info(app: AppHandle, state: State<'_, AppState>) -> Result<AppInfo> {
    Ok(app_info(&app, &state))
}

/// Renames this device, as the other devices show it.
#[tauri::command]
pub async fn set_device_name(app: AppHandle, name: String) -> Result<AppInfo> {
    let name = clean_device_name(&name)?;
    blocking(&app.clone(), move |state| {
        {
            let mut settings = state.settings();
            settings.device_name = name.clone();
            state.save_settings(&settings)?;
        }
        if let Ok(library) = state.library() {
            library.store.rename_device(&name)?;
        }
        Ok(app_info(&app, state))
    })
    .await
}

#[tauri::command]
pub async fn set_preferences(state: State<'_, AppState>, preferences: Value) -> Result<()> {
    let mut settings = state.settings();
    settings.set_preferences(preferences)?;
    state.save_settings(&settings)
}

// -- Library -----------------------------------------------------------------------------------

#[tauri::command]
pub async fn choose_library(app: AppHandle, path: String) -> Result<AppInfo> {
    blocking(&app.clone(), move |state| {
        let root = PathBuf::from(&path);
        state.open_library(&app, &root)?;
        let library_root = state.library()?.root.clone();
        let mut settings = state.settings();
        settings.library_root = Some(library_root);
        state.save_settings(&settings)?;
        drop(settings);
        Ok(app_info(&app, state))
    })
    .await
}

#[tauri::command]
pub async fn rescan_library(app: AppHandle, state: State<'_, AppState>) -> Result<()> {
    state.library()?;
    #[cfg(desktop)]
    state.request_scan(&app);
    // Nothing watches the folder there, so what a sync tool delivered is looked for too.
    #[cfg(mobile)]
    state.catch_up(&app);
    Ok(())
}

/// Every book, with the details the reader edited applied.
#[tauri::command]
pub async fn list_books(app: AppHandle) -> Result<Vec<BookEntry>> {
    blocking(&app, |state| {
        let records: HashMap<String, BookRecord> = state
            .library()?
            .store
            .books()
            .into_iter()
            .map(|r| (r.fingerprint.clone(), r))
            .collect();
        let books = state.index().books()?;
        Ok(books
            .into_iter()
            .map(|entry| match records.get(&entry.fingerprint) {
                Some(record) => entry.with_edits(record),
                None => entry,
            })
            .collect())
    })
    .await
}

/// The books other devices have and this one doesn't, from their cards (`cards`).
#[tauri::command]
pub async fn list_elsewhere_books(app: AppHandle) -> Result<Vec<ElsewhereBook>> {
    blocking(&app, |state| {
        let library = state.library()?;
        let local: HashSet<String> = state
            .index()
            .books()?
            .into_iter()
            .map(|b| b.fingerprint)
            .collect();
        let records = records_by_fingerprint(&library.store);
        Ok(cards::elsewhere(&library.store, &local, &records))
    })
    .await
}

/// The books this device asked the others for and is waiting for.
#[tauri::command]
pub async fn list_wanted_books(app: AppHandle) -> Result<Vec<WantedBook>> {
    blocking(&app, |state| Ok(state.sync.wanted(&state.library()?.store))).await
}

/// Asks the other devices for a book only they have (`sync::parcels`).
#[tauri::command]
pub async fn get_book_from_device(app: AppHandle, fingerprint: String) -> Result<Vec<WantedBook>> {
    check_fingerprint(&fingerprint)?;
    blocking(&app, move |state| {
        if state.sync.status().service.is_none() {
            return Err(Error::invalid("Turn sync on first, in Settings."));
        }
        let library = state.library()?;
        let store = &library.store;
        let records = records_by_fingerprint(store);
        let book = cards::elsewhere(store, &HashSet::new(), &records)
            .into_iter()
            .map(|book| book.entry)
            .find(|book| book.fingerprint == fingerprint)
            .ok_or_else(|| Error::BookNotFound(fingerprint.clone()))?;
        if book.size == 0 {
            return Err(Error::invalid(
                "Readlet on the device that has this book is too old to send it.",
            ));
        }
        if book.size > parcels::MAX_BOOK_BYTES {
            return Err(Error::invalid("This book is too large to send."));
        }
        let author = book.metadata.authors.first().map(String::as_str);
        let name = formats::file_stem(book.metadata.title.as_deref().unwrap_or(""), author)
            .unwrap_or_else(|| "Untitled".into());
        state.sync.ask_for(store, &fingerprint, name)?;
        Ok(state.sync.wanted(store))
    })
    .await
}

/// Takes `get_book_from_device` back.
#[tauri::command]
pub async fn stop_getting_book(app: AppHandle, fingerprint: String) -> Result<Vec<WantedBook>> {
    check_fingerprint(&fingerprint)?;
    blocking(&app, move |state| {
        let library = state.library()?;
        state.sync.stop_asking_for(&library.store, &fingerprint)?;
        Ok(state.sync.wanted(&library.store))
    })
    .await
}

/// The books devices used to have and have reading data for, from their cards (`cards`).
#[tauri::command]
pub async fn list_former_books(app: AppHandle) -> Result<Vec<BookEntry>> {
    blocking(&app, |state| {
        let library = state.library()?;
        let records = records_by_fingerprint(&library.store);
        Ok(cards::former(&library.store, &records))
    })
    .await
}

fn records_by_fingerprint(store: &Store) -> HashMap<String, BookRecord> {
    store
        .books()
        .into_iter()
        .map(|r| (r.fingerprint.clone(), r))
        .collect()
}

/// Some books, for refreshing them after another device edited their details. Books that aren't
/// in the library are left out.
#[tauri::command]
pub async fn get_books(app: AppHandle, fingerprints: Vec<String>) -> Result<Vec<BookEntry>> {
    for fp in &fingerprints {
        check_fingerprint(fp)?;
    }
    blocking(&app, move |state| {
        let mut books = Vec::new();
        for fp in fingerprints {
            match book_entry(state, &fp) {
                Ok(entry) => books.push(entry),
                Err(Error::BookNotFound(_)) => {}
                Err(e) => return Err(e),
            }
        }
        Ok(books)
    })
    .await
}

#[tauri::command]
pub async fn books_needing_metadata(app: AppHandle) -> Result<Vec<String>> {
    blocking(&app, |state| state.index().needing_metadata()).await
}

/// Updates this device's book cards once new books have been indexed.
#[tauri::command]
pub async fn share_books(app: AppHandle) -> Result<()> {
    blocking(&app, |state| {
        state.refresh_cards();
        Ok(())
    })
    .await
}

fn book_entry(state: &AppState, fp: &str) -> Result<BookEntry> {
    let entry = state
        .index()
        .book(fp)?
        .ok_or_else(|| Error::BookNotFound(fp.to_owned()))?;
    Ok(entry.with_edits(&state.library()?.store.book(fp)))
}

/// Changes some of a book's details (see `DETAIL_FIELDS`): a value per field, null to leave it
/// blank. The book's file is never changed; the edits are reading data, so they sync.
#[tauri::command]
pub async fn set_book_details(
    app: AppHandle,
    fingerprint: String,
    details: Map<String, Value>,
) -> Result<BookEntry> {
    check_fingerprint(&fingerprint)?;
    let details = details
        .into_iter()
        .map(|(field, value)| Ok((field.clone(), BookMetadata::clean_field(&field, value)?)))
        .collect::<Result<Vec<_>>>()?;
    blocking(&app, move |state| {
        if !state.index().contains(&fingerprint)? {
            return Err(Error::BookNotFound(fingerprint));
        }
        let store = &state.library()?.store;
        let previous = store.book(&fingerprint);
        store.update_book(&fingerprint, |record| {
            for (field, value) in details {
                let before = previous.details.get(&field).map(|e| e.updated_at);
                let updated_at = stamp_after(before.max(previous.details_reset_at));
                record.details.insert(field, Stamped { value, updated_at });
            }
            Ok(())
        })?;
        book_entry(state, &fingerprint)
    })
    .await
}

/// Sets the cover the reader chose (`None`: no cover at all). The thumbnail goes in this device's
/// folder in `.readlet/`, so the choice syncs with the record that points at it.
fn save_chosen_cover(
    state: &AppState,
    fingerprint: &str,
    image: Option<&[u8]>,
) -> Result<BookEntry> {
    if !state.index().contains(fingerprint)? {
        return Err(Error::BookNotFound(fingerprint.to_owned()));
    }
    let store = &state.library()?.store;
    let previous = store.book(fingerprint);
    let previous_cover = previous.details.get(COVER_FIELD);
    let updated_at = stamp_after(
        previous_cover
            .map(|e| e.updated_at)
            .max(previous.details_reset_at),
    );
    let value = match image {
        None => Value::Null,
        Some(bytes) => {
            let (file, path) = store.new_cover_path(fingerprint, updated_at);
            let palette = covers::store_cover(bytes, &path)?;
            serde_json::to_value(CoverEdit { file, palette })?
        }
    };
    store.update_book(fingerprint, |record| {
        record
            .details
            .insert(COVER_FIELD.to_owned(), Stamped { value, updated_at });
        Ok(())
    })?;
    if let Some(old) = previous_cover.and_then(|e| e.value.get("file")?.as_str()) {
        store.remove_own_cover(fingerprint, old);
    }
    book_entry(state, fingerprint)
}

/// Receives a cover the reader picked as the request body (an empty body means no cover), with
/// the book's fingerprint in the `x-fingerprint` header.
#[tauri::command]
pub async fn choose_book_cover(app: AppHandle, request: Request<'_>) -> Result<BookEntry> {
    let fingerprint = request
        .headers()
        .get("x-fingerprint")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
        .ok_or_else(|| Error::invalid("missing book id"))?;
    check_fingerprint(&fingerprint)?;
    let bytes = body_bytes(request.body())?;
    if bytes.len() > covers::MAX_COVER_BYTES {
        return Err(Error::invalid("the cover is too large"));
    }
    blocking(&app, move |state| {
        save_chosen_cover(
            state,
            &fingerprint,
            (!bytes.is_empty()).then_some(&bytes[..]),
        )
    })
    .await
}

/// Searches Open Library (docs/ONLINE.md): by ISBN when the query is one, by title and author
/// otherwise.
#[tauri::command]
pub async fn search_book_details(app: AppHandle, query: String) -> Result<Vec<Candidate>> {
    let query = model::limit_text(&query, 300);
    blocking(&app, move |_| lookup::search(&query)).await
}

/// One Open Library edition's details, for the reader to pick from.
#[tauri::command]
pub async fn fetch_book_details(
    app: AppHandle,
    work: String,
    edition: Option<String>,
) -> Result<FoundDetails> {
    blocking(&app, move |_| lookup::details(&work, edition.as_deref())).await
}

/// Downloads a cover from Open Library and makes it the book's cover.
#[tauri::command]
pub async fn choose_book_cover_online(
    app: AppHandle,
    fingerprint: String,
    cover: u64,
) -> Result<BookEntry> {
    check_fingerprint(&fingerprint)?;
    blocking(&app, move |state| {
        let bytes = lookup::cover(cover)?;
        save_chosen_cover(state, &fingerprint, Some(&bytes))
    })
    .await
}

/// Goes back to the details in the book's file, on every device.
#[tauri::command]
pub async fn reset_book_details(app: AppHandle, fingerprint: String) -> Result<BookEntry> {
    check_fingerprint(&fingerprint)?;
    blocking(&app, move |state| {
        if !state.index().contains(&fingerprint)? {
            return Err(Error::BookNotFound(fingerprint));
        }
        let store = &state.library()?.store;
        let previous = store.book(&fingerprint);
        let newest_edit = previous.details.values().map(|e| e.updated_at).max();
        store.update_book(&fingerprint, |record| {
            record.details_reset_at = Some(stamp_after(newest_edit.max(previous.details_reset_at)));
            record.details.clear();
            Ok(())
        })?;
        book_entry(state, &fingerprint)
    })
    .await
}

#[tauri::command]
pub async fn set_book_metadata(
    app: AppHandle,
    fingerprint: String,
    metadata: BookMetadata,
    error: Option<String>,
) -> Result<BookEntry> {
    check_fingerprint(&fingerprint)?;
    blocking(&app, move |state| {
        let metadata = metadata.sanitized();
        let error = error.map(|e| model::limit_text(&e, 500));
        let index = state.index();
        if !index.set_metadata(&fingerprint, &metadata, error.as_deref())? {
            return Err(Error::BookNotFound(fingerprint));
        }
        drop(index);
        book_entry(state, &fingerprint)
    })
    .await
}

/// Receives a cover as the request body (an empty body means the book has no cover) with the
/// book's fingerprint in the `x-fingerprint` header.
#[tauri::command]
pub async fn set_book_cover(app: AppHandle, request: Request<'_>) -> Result<BookEntry> {
    let fingerprint = request
        .headers()
        .get("x-fingerprint")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
        .ok_or_else(|| Error::invalid("missing book id"))?;
    check_fingerprint(&fingerprint)?;
    let bytes = body_bytes(request.body())?;
    if bytes.len() > covers::MAX_COVER_BYTES {
        return Err(Error::invalid("the cover is too large"));
    }
    blocking(&app, move |state| {
        if !state.index().contains(&fingerprint)? {
            return Err(Error::BookNotFound(fingerprint));
        }
        let dest = covers::cover_path(&state.paths.covers, &fingerprint);
        let (has_cover, palette) = if bytes.is_empty() {
            (false, Palette::from_seed(&fingerprint))
        } else {
            match covers::store_cover(&bytes, &dest) {
                Ok(palette) => (true, palette),
                Err(e) => {
                    log::info!("unusable cover for {fingerprint}: {e}");
                    (false, Palette::from_seed(&fingerprint))
                }
            }
        };
        if !has_cover {
            let _ = std::fs::remove_file(&dest);
        }
        state.index().set_cover(&fingerprint, has_cover, &palette)?;
        book_entry(state, &fingerprint)
    })
    .await
}

/// A request body sent as bytes. Desktop webviews deliver them raw; Android has no way to read a
/// request body, so Tauri sends the call through `postMessage` there and the bytes arrive as a
/// JSON array of numbers.
fn body_bytes(body: &InvokeBody) -> Result<Vec<u8>> {
    match body {
        InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        InvokeBody::Json(json) => {
            Vec::<u8>::deserialize(json).map_err(|_| Error::invalid("expected the cover as bytes"))
        }
    }
}

#[tauri::command]
pub async fn add_books(app: AppHandle, paths: Vec<String>) -> Result<Vec<String>> {
    let handle = app.clone();
    blocking(&app, move |state| {
        let sources: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
        let added = state.library()?.add_books(&sources)?;
        if !added.is_empty() {
            state.request_scan(&handle);
        }
        Ok(added)
    })
    .await
}

/// Searches Project Gutenberg for free books (docs/ONLINE.md).
#[tauri::command]
pub async fn search_free_books(app: AppHandle, query: String) -> Result<Vec<FreeBook>> {
    let query = model::limit_text(&query, 300);
    blocking(&app, move |_| catalog::search(&query)).await
}

/// Downloads a free book from Project Gutenberg into the library folder, as "Add books" would add
/// it. Returns the name it was added under; none if an identical copy is already there.
#[tauri::command]
pub async fn download_free_book(
    app: AppHandle,
    id: u64,
    title: String,
    author: Option<String>,
) -> Result<Vec<String>> {
    let handle = app.clone();
    blocking(&app, move |state| {
        let library = state.library()?;
        let name = catalog::file_name(id, &title, author.as_deref());
        // A folder per download, so two at once never share a file.
        let dir = state.paths.downloads.join(id.to_string());
        std::fs::create_dir_all(&dir)?;
        let file = dir.join(name);
        let added = catalog::download(id, &file).and_then(|()| library.add_books(&[file]));
        let _ = std::fs::remove_dir_all(&dir);
        let added = added?;
        if !added.is_empty() {
            state.request_scan(&handle);
        }
        Ok(added)
    })
    .await
}

/// Looks a word up in the dictionaries on this device.
#[tauri::command]
pub async fn look_up_word(
    app: AppHandle,
    word: String,
    language: Option<String>,
) -> Result<LookedUp> {
    blocking(&app, move |state| {
        state.dictionaries.look_up(&word, language.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn list_dictionaries(app: AppHandle) -> Result<Vec<DictionaryInfo>> {
    blocking(&app, |state| Ok(state.dictionaries.list())).await
}

/// Downloads a dictionary, reporting progress with `events::DICTIONARY_PROGRESS`.
#[tauri::command]
pub async fn download_dictionary(app: AppHandle, id: String) -> Result<Vec<DictionaryInfo>> {
    let handle = app.clone();
    blocking(&app, move |state| {
        // A few updates a second are plenty.
        let mut told = Instant::now();
        state.dictionaries.download(&id, |bytes| {
            if told.elapsed() >= Duration::from_millis(200) {
                told = Instant::now();
                let _ = handle.emit(events::DICTIONARY_PROGRESS, (&id, bytes));
            }
        })?;
        Ok(state.dictionaries.list())
    })
    .await
}

#[tauri::command]
pub async fn remove_dictionary(app: AppHandle, id: String) -> Result<Vec<DictionaryInfo>> {
    blocking(&app, move |state| {
        state.dictionaries.remove(&id)?;
        Ok(state.dictionaries.list())
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteReport {
    /// The books that were deleted (or whose files were already gone).
    deleted: Vec<String>,
    /// Why the others couldn't be, one message each.
    errors: Vec<String>,
}

/// Deletes books the reader chose to delete: to the trash on the desktop, for good on Android.
/// Their reading data stays in `.readlet/`. The index forgets them at once, so the next scan has
/// nothing to report.
#[tauri::command]
pub async fn delete_books(app: AppHandle, fingerprints: Vec<String>) -> Result<DeleteReport> {
    for fp in &fingerprints {
        check_fingerprint(fp)?;
    }
    blocking(&app, move |state| {
        let library = state.library()?;
        let mut deleted = Vec::new();
        let mut errors = Vec::new();
        for fp in fingerprints {
            let Some((rel_path, _)) = state.index().rel_path(&fp)? else {
                continue;
            };
            match library.delete_book(&rel_path) {
                Ok(()) => deleted.push(fp),
                Err(e) => {
                    log::warn!("couldn't delete book {fp}: {e}");
                    errors.push(e.to_string());
                }
            }
        }
        if !deleted.is_empty() {
            state.forget_books(&deleted)?;
        }
        Ok(DeleteReport { deleted, errors })
    })
    .await
}

#[tauri::command]
pub async fn reveal_book(app: AppHandle, fingerprint: String) -> Result<()> {
    check_fingerprint(&fingerprint)?;
    if cfg!(mobile) {
        return Err(Error::Unsupported("Showing a book in its folder"));
    }
    blocking(&app, move |state| {
        let (path, _) = state.book_path(&fingerprint)?;
        tauri_plugin_opener::reveal_item_in_dir(path)
            .map_err(|e| Error::invalid(format!("couldn't open the file manager: {e}")))
    })
    .await
}

// -- Reading data ------------------------------------------------------------------------------

#[tauri::command]
pub async fn list_records(app: AppHandle) -> Result<Vec<BookRecord>> {
    blocking(&app, |state| Ok(state.library()?.store.books())).await
}

#[tauri::command]
pub async fn get_record(app: AppHandle, fingerprint: String) -> Result<BookRecord> {
    check_fingerprint(&fingerprint)?;
    blocking(&app, move |state| {
        Ok(state.library()?.store.book(&fingerprint))
    })
    .await
}

/// Where each device last was in a book, the most recent first.
#[tauri::command]
pub async fn get_positions(app: AppHandle, fingerprint: String) -> Result<Vec<DevicePosition>> {
    check_fingerprint(&fingerprint)?;
    blocking(&app, move |state| {
        Ok(state.library()?.store.positions(&fingerprint))
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressInput {
    cfi: String,
    fraction: f64,
    label: Option<String>,
}

#[tauri::command]
pub async fn set_progress(
    app: AppHandle,
    fingerprint: String,
    progress: ProgressInput,
) -> Result<BookRecord> {
    check_fingerprint(&fingerprint)?;
    model::validate_cfi(&progress.cfi)?;
    model::validate_fraction(progress.fraction)?;
    blocking(&app, move |state| {
        let store = &state.library()?.store;
        let book = store.book(&fingerprint);
        // Later than the start of a reread too, or it would pass for the earlier reading's.
        let previous = readings::restarted_at(&book).max(book.progress.map(|p| p.updated_at));
        store.update_book(&fingerprint, |record| {
            record.progress = Some(Progress {
                cfi: progress.cfi,
                fraction: progress.fraction,
                label: progress.label.map(|l| model::limit_text(&l, 300)),
                updated_at: stamp_after(previous),
            });
            Ok(())
        })
    })
    .await
}

#[tauri::command]
pub async fn set_status(app: AppHandle, fingerprint: String, status: String) -> Result<BookRecord> {
    check_fingerprint(&fingerprint)?;
    model::validate_status(&status)?;
    blocking(&app, move |state| {
        let store = &state.library()?.store;
        let book = store.book(&fingerprint);
        let first_read = |since: i64| {
            store
                .sessions(since)
                .into_iter()
                .filter(|s| s.book == fingerprint && s.start > since)
                .map(|s| s.start)
                .min()
        };
        let id = uuid::Uuid::new_v4().to_string();
        match readings::set_status(&book, &status, reading_stamp(&book), &id, first_read) {
            Some(changed) => store.save_readings(&fingerprint, changed),
            None => Ok(book),
        }
    })
    .await
}

/// A timestamp after everything a book's status and readings have to win over.
fn reading_stamp(book: &BookRecord) -> i64 {
    let status = book.status.as_ref().map(|s| s.updated_at);
    let progress = book.progress.as_ref().map(|p| p.updated_at);
    let readings = book.readings.iter().map(|r| r.updated_at).max();
    stamp_after(status.max(progress).max(readings))
}

/// Undoes finishing a book: it's being read again, and that finish is gone.
#[tauri::command]
pub async fn reopen_book(app: AppHandle, fingerprint: String) -> Result<BookRecord> {
    check_fingerprint(&fingerprint)?;
    blocking(&app, move |state| {
        let store = &state.library()?.store;
        let book = store.book(&fingerprint);
        match readings::reopen(&book, reading_stamp(&book)) {
            Some(changed) => store.save_readings(&fingerprint, changed),
            None => Ok(book),
        }
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingInput {
    id: String,
    started_at: Option<i64>,
    finished_at: Option<i64>,
    #[serde(default)]
    deleted: bool,
}

/// Changes a reading's dates, adds a past reading (with a new id) or deletes one.
#[tauri::command]
pub async fn put_reading(
    app: AppHandle,
    fingerprint: String,
    reading: ReadingInput,
) -> Result<BookRecord> {
    check_fingerprint(&fingerprint)?;
    model::validate_id(&reading.id)?;
    if let (Some(start), Some(finish)) = (reading.started_at, reading.finished_at)
        && start > finish
    {
        return Err(Error::invalid(
            "a book can't be finished before it's started",
        ));
    }
    blocking(&app, move |state| {
        let store = &state.library()?.store;
        let mut book = store.book(&fingerprint);
        let at = reading_stamp(&book);
        let existing = book.readings.iter().position(|r| r.id == reading.id);
        let mut changed = match existing {
            Some(i) => book.readings.remove(i),
            None => Reading {
                finished: true,
                ..Reading::new(&reading.id)
            },
        };
        changed.started_at = reading.started_at;
        // One in progress is finished by its status.
        changed.finished_at = reading.finished_at.filter(|_| changed.finished);
        changed.deleted = reading.deleted && changed.finished;
        changed.updated_at = at;
        book.readings.push(changed);
        store.save_readings(&fingerprint, book)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationInput {
    id: String,
    kind: String,
    cfi: String,
    #[serde(default)]
    text: String,
    color: Option<String>,
    note: Option<String>,
    #[serde(default)]
    from_note: bool,
    name: Option<String>,
    chapter: Option<String>,
    fraction: Option<f64>,
    /// When it was made, if that was in another copy of the book.
    created_at: Option<i64>,
}

impl AnnotationInput {
    fn validate(&self) -> Result<()> {
        model::validate_id(&self.id)?;
        model::validate_cfi(&self.cfi)?;
        if !model::ANNOTATION_KINDS.contains(&self.kind.as_str()) {
            return Err(Error::invalid("unknown annotation kind"));
        }
        match (&self.kind[..], self.color.as_deref()) {
            ("highlight", Some(color)) if model::HIGHLIGHT_COLORS.contains(&color) => {}
            ("highlight", _) => return Err(Error::invalid("unknown highlight colour")),
            (_, Some(_)) => return Err(Error::invalid("only highlights have a colour")),
            _ => {}
        }
        if self.from_note && self.kind != "highlight" {
            return Err(Error::invalid("only highlights are made from notes"));
        }
        if self.name.is_some() && self.kind != "bookmark" {
            return Err(Error::invalid("only bookmarks have a name"));
        }
        if let Some(fraction) = self.fraction {
            model::validate_fraction(fraction)?;
        }
        Ok(())
    }
}

/// Creates or updates a highlight or bookmark.
#[tauri::command]
pub async fn put_annotation(
    app: AppHandle,
    fingerprint: String,
    annotation: AnnotationInput,
) -> Result<BookRecord> {
    check_fingerprint(&fingerprint)?;
    annotation.validate()?;
    blocking(&app, move |state| {
        let store = &state.library()?.store;
        let existing = store
            .book(&fingerprint)
            .annotations
            .into_iter()
            .find(|a| a.id == annotation.id);
        store.update_book(&fingerprint, |record| {
            let updated_at = stamp_after(existing.as_ref().map(|a| a.updated_at));
            let created_at = existing.as_ref().map_or_else(
                || annotation.created_at.unwrap_or(updated_at).min(updated_at),
                |a| a.created_at,
            );
            let note = annotation
                .note
                .map(|n| model::limit_text(&n, 20_000))
                .filter(|n| !n.trim().is_empty());
            let name = annotation
                .name
                .map(|n| model::limit_text(n.trim(), 200))
                .filter(|n| !n.is_empty());
            let new = Annotation {
                id: annotation.id,
                kind: annotation.kind,
                cfi: annotation.cfi,
                text: model::limit_text(&annotation.text, 10_000),
                color: annotation.color,
                note,
                from_note: annotation.from_note,
                name,
                chapter: annotation.chapter.map(|c| model::limit_text(&c, 300)),
                fraction: annotation.fraction,
                created_at,
                updated_at,
                deleted: false,
            };
            record.annotations.retain(|a| a.id != new.id);
            record.annotations.push(new);
            Ok(())
        })
    })
    .await
}

#[tauri::command]
pub async fn delete_annotation(
    app: AppHandle,
    fingerprint: String,
    id: String,
) -> Result<BookRecord> {
    check_fingerprint(&fingerprint)?;
    model::validate_id(&id)?;
    blocking(&app, move |state| {
        let store = &state.library()?.store;
        let Some(mut tombstone) = store
            .book(&fingerprint)
            .annotations
            .into_iter()
            .find(|a| a.id == id)
        else {
            return Err(Error::invalid("that highlight doesn't exist"));
        };
        tombstone.updated_at = stamp_after(Some(tombstone.updated_at));
        tombstone.deleted = true;
        store.update_book(&fingerprint, |record| {
            record.annotations.retain(|a| a.id != id);
            record.annotations.push(tombstone);
            Ok(())
        })
    })
    .await
}

// -- Sessions, goals, shelves ------------------------------------------------------------------

fn validate_session(session: &Session) -> Result<()> {
    model::validate_id(&session.id)?;
    check_fingerprint(&session.book)?;
    model::validate_fraction(session.start_fraction)?;
    model::validate_fraction(session.end_fraction)?;
    let span = session.end - session.start;
    if span < 0 || session.active_ms < 0 || session.active_ms > span + 1_000 {
        return Err(Error::invalid("invalid session times"));
    }
    // Nobody reads 3,000 words a minute; anything above is a counting bug.
    if i64::from(session.words) > session.active_ms / 20 + 100 {
        return Err(Error::invalid("implausible word count"));
    }
    Ok(())
}

#[tauri::command]
pub async fn list_sessions(app: AppHandle, since: i64) -> Result<Vec<Session>> {
    blocking(&app, move |state| {
        Ok(state.library()?.store.sessions(since))
    })
    .await
}

#[tauri::command]
pub async fn checkpoint_session(app: AppHandle, session: Session) -> Result<()> {
    validate_session(&session)?;
    blocking(&app, move |state| {
        state.library()?.store.checkpoint_session(&session)
    })
    .await
}

#[tauri::command]
pub async fn finish_session(app: AppHandle, session: Session) -> Result<()> {
    validate_session(&session)?;
    blocking(&app, move |state| {
        state.library()?.store.finish_session(&session)
    })
    .await
}

#[tauri::command]
pub async fn get_profile(app: AppHandle) -> Result<Profile> {
    blocking(&app, |state| Ok(state.library()?.store.profile())).await
}

#[tauri::command]
pub async fn set_daily_goal(app: AppHandle, minutes: u32) -> Result<Profile> {
    if !(1..=24 * 60).contains(&minutes) {
        return Err(Error::invalid(
            "the daily goal must be between 1 minute and 24 hours",
        ));
    }
    blocking(&app, move |state| {
        let store = &state.library()?.store;
        let previous = store.profile().daily_minutes.map(|d| d.updated_at);
        store.update_profile(|p| {
            p.daily_minutes = Some(Stamped {
                value: minutes,
                updated_at: stamp_after(previous),
            })
        })
    })
    .await
}

#[tauri::command]
pub async fn set_yearly_goal(app: AppHandle, goal: YearlyGoal) -> Result<Profile> {
    if !model::GOAL_UNITS.contains(&goal.unit.as_str()) || !(1..=1_000_000).contains(&goal.target) {
        return Err(Error::invalid("invalid yearly goal"));
    }
    blocking(&app, move |state| {
        let store = &state.library()?.store;
        let previous = store.profile().yearly_goal.map(|g| g.updated_at);
        store.update_profile(|p| {
            let replaced = p.yearly_goal.replace(Stamped {
                value: goal,
                updated_at: stamp_after(previous),
            });
            p.goal_history.extend(replaced);
        })
    })
    .await
}

#[tauri::command]
pub async fn list_shelves(app: AppHandle) -> Result<Vec<Shelf>> {
    blocking(&app, |state| Ok(state.library()?.store.shelves())).await
}

#[derive(Deserialize)]
pub struct ShelfInput {
    id: String,
    name: String,
    books: Vec<String>,
}

#[tauri::command]
pub async fn put_shelf(app: AppHandle, shelf: ShelfInput) -> Result<Vec<Shelf>> {
    model::validate_id(&shelf.id)?;
    let name = shelf.name.trim().to_owned();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(Error::invalid("shelf names must be 1–100 characters"));
    }
    for book in &shelf.books {
        check_fingerprint(book)?;
    }
    blocking(&app, move |state| {
        let store = &state.library()?.store;
        let previous = store
            .shelves()
            .into_iter()
            .find(|s| s.id == shelf.id)
            .map(|s| s.updated_at);
        let mut books = shelf.books;
        books.dedup();
        store.put_shelf(Shelf {
            id: shelf.id,
            name,
            books,
            updated_at: stamp_after(previous),
            deleted: false,
        })
    })
    .await
}

#[tauri::command]
pub async fn delete_shelf(app: AppHandle, id: String) -> Result<Vec<Shelf>> {
    model::validate_id(&id)?;
    blocking(&app, move |state| {
        let store = &state.library()?.store;
        let Some(mut shelf) = store.shelves().into_iter().find(|s| s.id == id) else {
            return Ok(store.shelves());
        };
        shelf.updated_at = stamp_after(Some(shelf.updated_at));
        shelf.deleted = true;
        store.put_shelf(shelf)
    })
    .await
}

#[tauri::command]
pub async fn list_resurfaced(app: AppHandle) -> Result<Vec<Resurfaced>> {
    blocking(&app, |state| Ok(state.library()?.store.resurfaced())).await
}

#[tauri::command]
pub async fn log_resurfaced(app: AppHandle, entries: Vec<Resurfaced>) -> Result<()> {
    for entry in &entries {
        model::validate_id(&entry.highlight)?;
        model::validate_day(&entry.day)?;
    }
    blocking(&app, move |state| {
        state.library()?.store.log_resurfaced(&entries)
    })
    .await
}

// -- Export ------------------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct ExportFile {
    name: String,
    content: String,
}

fn valid_export_name(name: &str) -> bool {
    name.ends_with(".md")
        && !name.starts_with('.')
        && name.chars().count() <= 200
        && !name.chars().any(|c| matches!(c, '/' | '\\' | ':' | '\0'))
}

/// Writes Markdown files into a folder the reader picked. Existing files with the same names
/// are replaced (re-exporting updates them).
#[tauri::command]
pub async fn export_markdown(app: AppHandle, dir: String, files: Vec<ExportFile>) -> Result<usize> {
    let dir = PathBuf::from(dir);
    if !dir.is_dir() {
        return Err(Error::FolderUnavailable(dir.display().to_string()));
    }
    if let Some(bad) = files.iter().find(|f| !valid_export_name(&f.name)) {
        return Err(Error::invalid(format!("invalid file name: {}", bad.name)));
    }
    blocking(&app, move |_| {
        for file in &files {
            fsutil::write_atomic(&dir.join(&file.name), file.content.as_bytes())?;
        }
        Ok(files.len())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(kind: &str, color: Option<&str>) -> AnnotationInput {
        AnnotationInput {
            id: "a1".into(),
            kind: kind.into(),
            cfi: "epubcfi(/6/2!/4,/1:0,/1:3)".into(),
            text: "Hi".into(),
            color: color.map(Into::into),
            note: None,
            from_note: false,
            name: None,
            chapter: None,
            fraction: Some(0.5),
            created_at: None,
        }
    }

    #[test]
    fn reads_bytes_sent_raw_or_as_json() {
        let raw = InvokeBody::Raw(vec![1, 2, 255]);
        assert_eq!(body_bytes(&raw).unwrap(), vec![1, 2, 255]);
        let json = InvokeBody::Json(serde_json::json!([1, 2, 255]));
        assert_eq!(body_bytes(&json).unwrap(), vec![1, 2, 255]);
        assert!(body_bytes(&InvokeBody::Json(serde_json::json!([256]))).is_err());
        assert!(body_bytes(&InvokeBody::Json(serde_json::json!({ "a": 1 }))).is_err());
    }

    #[test]
    fn validates_annotations() {
        assert!(input("highlight", Some("mint")).validate().is_ok());
        assert!(input("highlight", None).validate().is_err());
        assert!(input("highlight", Some("neon")).validate().is_err());
        assert!(input("bookmark", None).validate().is_ok());
        assert!(input("bookmark", Some("mint")).validate().is_err());
        assert!(input("scribble", None).validate().is_err());

        let named = |kind: &str, color: Option<&str>| AnnotationInput {
            name: Some("The storm".into()),
            ..input(kind, color)
        };
        assert!(named("bookmark", None).validate().is_ok());
        assert!(named("highlight", Some("mint")).validate().is_err());

        let from_note = |kind: &str, color: Option<&str>| AnnotationInput {
            from_note: true,
            ..input(kind, color)
        };
        assert!(from_note("highlight", Some("butter")).validate().is_ok());
        assert!(from_note("bookmark", None).validate().is_err());
    }

    #[test]
    fn validates_sessions() {
        let mut session = Session {
            id: "s1".into(),
            book: "0123456789abcdef0123456789abcdef".into(),
            start: 1_000,
            end: 61_000,
            active_ms: 60_000,
            start_fraction: 0.1,
            end_fraction: 0.2,
            words: 0,
        };
        assert!(validate_session(&session).is_ok());
        session.active_ms = 120_000;
        assert!(validate_session(&session).is_err());
        session.active_ms = 0;
        session.end = 0;
        assert!(validate_session(&session).is_err());
    }

    #[test]
    fn validates_export_names() {
        assert!(valid_export_name("Pride and Prejudice.md"));
        assert!(!valid_export_name("../x.md"));
        assert!(!valid_export_name(".hidden.md"));
        assert!(!valid_export_name("notes.txt"));
    }

    #[test]
    fn stamps_are_strictly_increasing() {
        let far_future = now_ms() + 1_000_000;
        assert_eq!(stamp_after(Some(far_future)), far_future + 1);
        assert!(stamp_after(None) > 0);
    }
}

// -- Sync --------------------------------------------------------------------------------------

#[tauri::command]
pub async fn sync_status(state: State<'_, AppState>) -> Result<SyncStatus> {
    Ok(state.sync.status())
}

/// Connects kDrive with the reader's token and their drive's address (or number).
#[tauri::command]
pub async fn connect_kdrive(app: AppHandle, token: String, drive: String) -> Result<SyncStatus> {
    blocking(&app.clone(), move |state| {
        state.sync.connect_kdrive(&app, &token, &drive)
    })
    .await
}

#[tauri::command]
pub async fn disconnect_sync(app: AppHandle) -> Result<SyncStatus> {
    blocking(&app.clone(), move |state| state.sync.disconnect(&app)).await
}

/// Whether a kDrive token from before is kept on this device, to connect again with.
#[tauri::command]
pub async fn kdrive_token_saved(app: AppHandle) -> Result<bool> {
    blocking(&app.clone(), move |state| state.sync.has_saved_token(&app)).await
}

#[tauri::command]
pub async fn forget_kdrive_token(app: AppHandle) -> Result<()> {
    blocking(&app.clone(), move |state| state.sync.forget_token(&app)).await
}

/// A full pass now (the reader pressed "Sync now").
#[tauri::command]
pub async fn sync_now(state: State<'_, AppState>) -> Result<SyncStatus> {
    state.sync.sync_now();
    Ok(state.sync.status())
}

/// A full pass unless one just happened: the reader is opening a book, and may have read on in
/// it elsewhere.
#[tauri::command]
pub async fn sync_soon(state: State<'_, AppState>) -> Result<()> {
    state.sync.refresh();
    Ok(())
}
