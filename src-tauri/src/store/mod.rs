//! Reading data, stored next to the books so it syncs with them (docs/PLAN.md §4):
//!
//! ```text
//! <library>/.readlet/devices/<device-id>/
//!   device.json                  { name } so people can tell the folders apart
//!   books/<fingerprint>.json     progress, status, readings, highlights, notes, bookmarks,
//!                                edited details
//!   covers/<fingerprint>-<t>.jpg covers the reader chose (the record says which one applies)
//!   catalog.json                 the books this device has, so others can show them (`cards`)
//!   cards/<fingerprint>.jpg      small covers of those books, for the ones being read
//!   wanted.json                  books asked for from the other devices (`sync::parcels`)
//!   profile.json                 reading goals
//!   shelves.json
//!   sessions/<year>.jsonl        append-only reading sessions
//!   sessions/open.json           the session in progress, appended when it ends
//!   resurfaced.jsonl             which highlights were shown, and when
//! ```
//!
//! This device only ever writes inside its own folder, so a sync tool never sees two machines
//! editing the same file. Reads merge every device's folder (see `merge`).

pub mod merge;
pub mod model;
pub mod readings;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{self, BufRead, BufReader};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{Error, Result};
use crate::fsutil;
use crate::library::fingerprint;
use crate::settings::is_valid_device_id;
use model::{BookRecord, Profile, Progress, Resurfaced, Session, Shelf, ShelvesDoc, Stamped};

pub const STORE_DIR: &str = ".readlet";
pub const DEVICES_DIR: &str = "devices";
const DEVICE_FILE: &str = "device.json";
const BOOKS_DIR: &str = "books";
const SESSIONS_DIR: &str = "sessions";
const COVERS_DIR: &str = "covers";
const CARDS_DIR: &str = "cards";
const CATALOG_FILE: &str = "catalog.json";
const WANTED_FILE: &str = "wanted.json";
/// A request nobody answered in this long is forgotten, so a device that's no longer used can't
/// keep the others sending it books.
const WANTED_FOR_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// The session in progress. Only this device ever reads it, so it isn't synced.
pub const OPEN_SESSION: &str = "open.json";

/// What kind of reading data a changed file holds; used to tell the UI what to reload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StoreChange {
    Book(String),
    Sessions,
    Profile,
    Shelves,
    Resurfaced,
    /// Which books another device has, or what it's called.
    Catalog,
}

/// A batch of changes made by other devices, as sent to the UI.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoreChanges {
    pub books: Vec<String>,
    pub sessions: bool,
    pub profile: bool,
    pub shelves: bool,
    pub resurfaced: bool,
    pub catalog: bool,
}

impl StoreChanges {
    pub fn add(&mut self, change: StoreChange) {
        match change {
            StoreChange::Book(fp) => {
                if !self.books.contains(&fp) {
                    self.books.push(fp);
                }
            }
            StoreChange::Sessions => self.sessions = true,
            StoreChange::Profile => self.profile = true,
            StoreChange::Shelves => self.shelves = true,
            StoreChange::Resurfaced => self.resurfaced = true,
            StoreChange::Catalog => self.catalog = true,
        }
    }

    pub fn is_empty(&self) -> bool {
        self == &Self::default()
    }
}

/// A device with a folder in the store.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: String,
    pub name: String,
}

#[derive(Serialize, Deserialize)]
struct DeviceDoc {
    name: String,
}

/// A book this device asked the others for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Wanted {
    pub asked_at: i64,
    /// What to call its file once it's here, without the extension.
    pub name: String,
}

#[derive(Default, Serialize, Deserialize)]
struct WantedDoc {
    #[serde(default)]
    books: BTreeMap<String, Wanted>,
}

/// Where one device last was in a book.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevicePosition {
    pub device: Device,
    /// This device's own position.
    pub own: bool,
    pub progress: Progress,
}

pub struct Store {
    devices_dir: PathBuf,
    device_id: String,
    /// Merged book records, loaded lazily and kept up to date on writes and sync events.
    books: Mutex<Option<HashMap<String, BookRecord>>>,
    /// Held while `wanted.json` changes: the reader and the sync thread both change it.
    wanted: Mutex<()>,
}

impl Store {
    /// Opens (and creates) this device's folder in the library and recovers a session that was
    /// still open when the app last quit.
    pub fn open(library_root: &Path, device_id: &str, device_name: &str) -> Result<Self> {
        let store = Self {
            devices_dir: library_root.join(STORE_DIR).join(DEVICES_DIR),
            device_id: device_id.to_owned(),
            books: Mutex::new(None),
            wanted: Mutex::new(()),
        };
        fs::create_dir_all(store.own_dir().join(BOOKS_DIR))?;
        store.rename_device(device_name)?;
        store.recover_open_session()?;
        Ok(store)
    }

    /// The folder holding every device's folder, which sync mirrors.
    pub fn devices_dir(&self) -> &Path {
        &self.devices_dir
    }

    pub fn device_id(&self) -> &str {
        &self.device_id
    }

    fn own_dir(&self) -> PathBuf {
        self.devices_dir.join(&self.device_id)
    }

    /// Writes this device's name next to its data, if it changed.
    pub fn rename_device(&self, name: &str) -> Result<()> {
        let path = self.own_dir().join(DEVICE_FILE);
        let current = fsutil::read_json::<DeviceDoc>(&path).ok().flatten();
        if current.is_none_or(|doc| doc.name != name) {
            fsutil::write_json(
                &path,
                &DeviceDoc {
                    name: name.to_owned(),
                },
            )?;
        }
        Ok(())
    }

    /// Every device with a folder here, this one included, by name.
    pub fn devices(&self) -> Vec<Device> {
        let mut devices: Vec<Device> = self
            .device_dirs()
            .iter()
            .filter_map(|dir| {
                let id = dir.file_name()?.to_str()?.to_owned();
                let name = Self::read_doc::<DeviceDoc>(&dir.join(DEVICE_FILE))
                    .map(|doc| doc.name.trim().to_owned())
                    .filter(|name| !name.is_empty())
                    .unwrap_or_else(|| "Another device".to_owned());
                Some(Device { id, name })
            })
            .collect();
        devices.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));
        devices
    }

    /// Every device folder, this one included.
    fn device_dirs(&self) -> Vec<PathBuf> {
        let Ok(entries) = fs::read_dir(&self.devices_dir) else {
            return vec![];
        };
        let mut dirs: Vec<PathBuf> = entries
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .filter(|e| e.file_name().to_str().is_some_and(is_valid_device_id))
            .map(|e| e.path())
            .collect();
        dirs.sort();
        dirs
    }

    /// Reads a JSON document, treating a corrupt file (for example one a sync tool is still
    /// writing) as missing rather than failing the whole read.
    fn read_doc<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
        match fsutil::read_json(path) {
            Ok(doc) => doc,
            Err(e) => {
                log::warn!("skipping unreadable store file {}: {e}", path.display());
                None
            }
        }
    }

    /// This device's own copy of a document, to change and write back. One that doesn't parse is
    /// set aside under another name first, since writing would replace it and what's in it; one
    /// that can't be read at all stops the change.
    fn own_doc<T: DeserializeOwned>(path: &Path) -> Result<Option<T>> {
        match fsutil::read_json(path) {
            Err(Error::Json(e)) => {
                let aside = path.with_extension(format!("damaged-{}", fsutil::now_ms()));
                log::error!(
                    "{} is damaged ({e}); kept as {}",
                    path.display(),
                    aside.display()
                );
                fs::rename(path, &aside)?;
                Ok(None)
            }
            doc => doc,
        }
    }

    // -- Books ---------------------------------------------------------------------------------

    fn book_file(dir: &Path, fingerprint: &str) -> PathBuf {
        dir.join(BOOKS_DIR).join(format!("{fingerprint}.json"))
    }

    fn load_merged_book(&self, fingerprint: &str) -> BookRecord {
        let records = self
            .device_dirs()
            .into_iter()
            .filter_map(|dir| Self::read_doc::<BookRecord>(&Self::book_file(&dir, fingerprint)));
        merge::merge_books(fingerprint, records)
    }

    fn load_all_books(&self) -> HashMap<String, BookRecord> {
        let mut per_book: HashMap<String, Vec<BookRecord>> = HashMap::new();
        for dir in self.device_dirs() {
            let Ok(entries) = fs::read_dir(dir.join(BOOKS_DIR)) else {
                continue;
            };
            for entry in entries.filter_map(|e| e.ok()) {
                let name = entry.file_name();
                let Some(fp) = name.to_str().and_then(|n| n.strip_suffix(".json")) else {
                    continue;
                };
                if !fingerprint::is_valid(fp) {
                    continue;
                }
                if let Some(record) = Self::read_doc::<BookRecord>(&entry.path()) {
                    per_book.entry(fp.to_owned()).or_default().push(record);
                }
            }
        }
        per_book
            .into_iter()
            .map(|(fp, records)| {
                let merged = merge::merge_books(&fp, records);
                (fp, merged)
            })
            .collect()
    }

    /// All books that have reading data, merged across devices.
    pub fn books(&self) -> Vec<BookRecord> {
        let mut cache = self.books.lock().unwrap_or_else(|e| e.into_inner());
        cache
            .get_or_insert_with(|| self.load_all_books())
            .values()
            .cloned()
            .collect()
    }

    /// One book's reading data, merged across devices.
    pub fn book(&self, fingerprint: &str) -> BookRecord {
        self.with_book(fingerprint, BookRecord::clone)
    }

    /// One edited detail of a book (see `BookRecord::details`), without copying its whole record:
    /// covers are served one request at a time.
    pub fn book_detail(&self, fingerprint: &str, field: &str) -> Option<Stamped<Value>> {
        self.with_book(fingerprint, |record| record.details.get(field).cloned())
    }

    fn with_book<T>(&self, fingerprint: &str, read: impl FnOnce(&BookRecord) -> T) -> T {
        let mut cache = self.books.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(record) = cache.as_ref().and_then(|c| c.get(fingerprint)) {
            return read(record);
        }
        let record = self.load_merged_book(fingerprint);
        let result = read(&record);
        if let Some(cache) = cache.as_mut() {
            cache.insert(fingerprint.to_owned(), record);
        }
        result
    }

    /// Changes this device's copy of a book's record and returns the new merged record.
    pub fn update_book(
        &self,
        fingerprint: &str,
        change: impl FnOnce(&mut BookRecord) -> Result<()>,
    ) -> Result<BookRecord> {
        let mut cache = self.books.lock().unwrap_or_else(|e| e.into_inner());
        let path = Self::book_file(&self.own_dir(), fingerprint);
        let mut own =
            Self::own_doc::<BookRecord>(&path)?.unwrap_or_else(|| BookRecord::new(fingerprint));
        own.fingerprint = fingerprint.to_owned();
        change(&mut own)?;
        fsutil::write_json(&path, &own)?;
        let merged = self.load_merged_book(fingerprint);
        if let Some(cache) = cache.as_mut() {
            cache.insert(fingerprint.to_owned(), merged.clone());
        }
        Ok(merged)
    }

    /// Saves a book's status and readings, as changed from its merged record.
    pub fn save_readings(&self, fingerprint: &str, changed: BookRecord) -> Result<BookRecord> {
        self.update_book(fingerprint, |own| {
            own.status = changed.status;
            own.readings
                .retain(|r| !changed.readings.iter().any(|c| c.id == r.id));
            own.readings.extend(changed.readings);
            Ok(())
        })
    }

    /// Where each device last was in a book, the most recent first. The merged record only keeps
    /// the newest position; this keeps them apart so the reader can be told where the others are.
    /// Places from before the book was started over are left out.
    pub fn positions(&self, fingerprint: &str) -> Vec<DevicePosition> {
        let since = self.with_book(fingerprint, readings::restarted_at);
        let mut positions: Vec<DevicePosition> = self
            .devices()
            .into_iter()
            .filter_map(|device| {
                let dir = self.devices_dir.join(&device.id);
                let record = Self::read_doc::<BookRecord>(&Self::book_file(&dir, fingerprint))?;
                Some(DevicePosition {
                    own: device.id == self.device_id,
                    progress: record.progress?,
                    device,
                })
            })
            .collect();
        positions.retain(|p| since.is_none_or(|at| p.progress.updated_at >= at));
        positions.sort_by_key(|p| std::cmp::Reverse(p.progress.updated_at));
        positions
    }

    /// Drops cached records after another device's files changed.
    pub fn invalidate_books(&self, fingerprints: &[String]) {
        let mut cache = self.books.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(cache) = cache.as_mut() {
            for fp in fingerprints {
                let merged = self.load_merged_book(fp);
                cache.insert(fp.clone(), merged);
            }
        }
    }

    // -- Chosen covers -------------------------------------------------------------------------

    /// Where this device keeps a cover the reader chose: the path that goes in the book's record
    /// (relative to the devices folder) and the file itself. `stamp` makes each choice a new file,
    /// so a record never points at a file that's being replaced.
    pub fn new_cover_path(&self, fingerprint: &str, stamp: i64) -> (String, PathBuf) {
        let rel = format!("{}/{COVERS_DIR}/{fingerprint}-{stamp}.jpg", self.device_id);
        let path = self.devices_dir.join(&rel);
        (rel, path)
    }

    /// The file behind a cover path from a book's record. Records sync from other devices, so the
    /// path is checked against the shape `new_cover_path` gives rather than trusted.
    pub fn cover_file(&self, fingerprint: &str, rel: &str) -> Option<PathBuf> {
        let [device, dir, file] = rel.split('/').collect::<Vec<_>>()[..] else {
            return None;
        };
        let stamp = file
            .strip_prefix(fingerprint)?
            .strip_prefix('-')?
            .strip_suffix(".jpg")?;
        let valid = is_valid_device_id(device)
            && dir == COVERS_DIR
            && !stamp.is_empty()
            && stamp.bytes().all(|b| b.is_ascii_digit());
        valid.then(|| self.devices_dir.join(device).join(COVERS_DIR).join(file))
    }

    /// Deletes a cover this device chose earlier, once it's been replaced. Other devices' covers
    /// are theirs to delete.
    pub fn remove_own_cover(&self, fingerprint: &str, rel: &str) {
        let own = rel
            .strip_prefix(&self.device_id)
            .is_some_and(|rest| rest.starts_with('/'));
        if let Some(path) = self.cover_file(fingerprint, rel).filter(|_| own) {
            let _ = fs::remove_file(path);
        }
    }

    // -- Catalogs --------------------------------------------------------------------------------

    /// This device's catalog of its books, as last written.
    pub fn own_catalog<T: DeserializeOwned>(&self) -> Option<T> {
        Self::read_doc(&self.own_dir().join(CATALOG_FILE))
    }

    /// Writes this device's catalog. Returns false (and writes nothing) when it hasn't changed,
    /// so a sync tool isn't handed the same file again.
    pub fn write_catalog<T: Serialize + PartialEq + DeserializeOwned>(
        &self,
        doc: &T,
    ) -> Result<bool> {
        if self.own_catalog::<T>().as_ref() == Some(doc) {
            return Ok(false);
        }
        fsutil::write_json(&self.own_dir().join(CATALOG_FILE), doc)?;
        Ok(true)
    }

    /// The other devices' catalogs, each with its device.
    pub fn other_catalogs<T: DeserializeOwned>(&self) -> Vec<(Device, T)> {
        self.devices()
            .into_iter()
            .filter(|device| device.id != self.device_id)
            .filter_map(|device| {
                let doc = Self::read_doc(&self.devices_dir.join(&device.id).join(CATALOG_FILE))?;
                Some((device, doc))
            })
            .collect()
    }

    /// Where this device keeps the small cover it shares for a book.
    pub fn own_card_path(&self, fingerprint: &str) -> PathBuf {
        self.own_dir()
            .join(CARDS_DIR)
            .join(format!("{fingerprint}.jpg"))
    }

    /// The books this device shares a small cover for.
    pub fn own_card_fingerprints(&self) -> Vec<String> {
        let Ok(entries) = fs::read_dir(self.own_dir().join(CARDS_DIR)) else {
            return vec![];
        };
        entries
            .filter_map(|e| e.ok())
            .filter_map(|e| {
                let name = e.file_name();
                let fp = name.to_str()?.strip_suffix(".jpg")?;
                fingerprint::is_valid(fp).then(|| fp.to_owned())
            })
            .collect()
    }

    /// A small cover another device (or this one) shares for a book it has.
    pub fn card_cover(&self, fingerprint: &str) -> Option<PathBuf> {
        self.device_dirs()
            .into_iter()
            .map(|dir| dir.join(CARDS_DIR).join(format!("{fingerprint}.jpg")))
            .find(|path| path.is_file())
    }

    // -- Books asked for from other devices ------------------------------------------------------

    fn wanted_in(dir: &Path) -> BTreeMap<String, Wanted> {
        let mut books = Self::read_doc::<WantedDoc>(&dir.join(WANTED_FILE))
            .unwrap_or_default()
            .books;
        let since = fsutil::now_ms() - WANTED_FOR_MS;
        books.retain(|fp, wanted| fingerprint::is_valid(fp) && wanted.asked_at > since);
        books
    }

    /// The books this device is waiting for.
    pub fn wanted(&self) -> BTreeMap<String, Wanted> {
        Self::wanted_in(&self.own_dir())
    }

    /// The books other devices are waiting for.
    pub fn wanted_elsewhere(&self) -> HashSet<String> {
        let own = self.own_dir();
        self.device_dirs()
            .iter()
            .filter(|dir| **dir != own)
            .flat_map(|dir| Self::wanted_in(dir).into_keys())
            .collect()
    }

    /// Changes what this device is waiting for.
    pub fn change_wanted(&self, change: impl FnOnce(&mut BTreeMap<String, Wanted>)) -> Result<()> {
        let _held = self.wanted.lock().unwrap_or_else(|e| e.into_inner());
        let before = self.wanted();
        let mut books = before.clone();
        change(&mut books);
        if books != before {
            fsutil::write_json(&self.own_dir().join(WANTED_FILE), &WantedDoc { books })?;
        }
        Ok(())
    }

    // -- Profile and shelves -------------------------------------------------------------------

    pub fn profile(&self) -> Profile {
        merge::merge_profiles(
            self.device_dirs()
                .iter()
                .filter_map(|dir| Self::read_doc::<Profile>(&dir.join("profile.json"))),
        )
    }

    pub fn update_profile(&self, change: impl FnOnce(&mut Profile)) -> Result<Profile> {
        let path = self.own_dir().join("profile.json");
        let mut own = Self::own_doc::<Profile>(&path)?.unwrap_or_default();
        change(&mut own);
        fsutil::write_json(&path, &own)?;
        Ok(self.profile())
    }

    pub fn shelves(&self) -> Vec<Shelf> {
        merge::merge_shelves(
            self.device_dirs()
                .iter()
                .filter_map(|dir| Self::read_doc::<ShelvesDoc>(&dir.join("shelves.json")))
                .map(|doc| doc.shelves),
        )
    }

    /// Writes one shelf (new, changed or deleted) and returns the merged shelves.
    pub fn put_shelf(&self, shelf: Shelf) -> Result<Vec<Shelf>> {
        let path = self.own_dir().join("shelves.json");
        let mut own = Self::own_doc::<ShelvesDoc>(&path)?.unwrap_or_default();
        own.shelves.retain(|s| s.id != shelf.id);
        own.shelves.push(shelf);
        fsutil::write_json(&path, &own)?;
        Ok(self.shelves())
    }

    // -- Sessions ------------------------------------------------------------------------------

    fn sessions_dir(&self) -> PathBuf {
        self.own_dir().join(SESSIONS_DIR)
    }

    /// Saves the session in progress so a crash loses at most one checkpoint interval.
    pub fn checkpoint_session(&self, session: &Session) -> Result<()> {
        fsutil::write_json(&self.sessions_dir().join(OPEN_SESSION), session)
    }

    /// Appends a finished session to this year's log and clears the checkpoint.
    pub fn finish_session(&self, session: &Session) -> Result<()> {
        let path = self
            .sessions_dir()
            .join(format!("{}.jsonl", year_of(session.start)));
        fsutil::append_line(&path, &serde_json::to_string(session)?)?;
        match fs::remove_file(self.sessions_dir().join(OPEN_SESSION)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }

    fn recover_open_session(&self) -> Result<()> {
        let path = self.sessions_dir().join(OPEN_SESSION);
        match Self::read_doc::<Session>(&path) {
            Some(session) => self.finish_session(&session),
            None => {
                let _ = fs::remove_file(path);
                Ok(())
            }
        }
    }

    /// Every device's sessions that ended at or after `since` (ms since the epoch).
    pub fn sessions(&self, since: i64) -> Vec<Session> {
        let first_year = year_of(since);
        let mut all = Vec::new();
        for dir in self.device_dirs() {
            let Ok(entries) = fs::read_dir(dir.join(SESSIONS_DIR)) else {
                continue;
            };
            for entry in entries.filter_map(|e| e.ok()) {
                let name = entry.file_name();
                let Some(year) = name
                    .to_str()
                    .and_then(|n| n.strip_suffix(".jsonl"))
                    .and_then(|y| y.parse::<i32>().ok())
                else {
                    continue;
                };
                if year >= first_year {
                    all.extend(
                        read_jsonl::<Session>(&entry.path())
                            .into_iter()
                            .filter(|s| s.end >= since),
                    );
                }
            }
        }
        merge::dedupe_sessions(all)
    }

    // -- Resurfaced highlights -----------------------------------------------------------------

    pub fn log_resurfaced(&self, entries: &[Resurfaced]) -> Result<()> {
        let path = self.own_dir().join("resurfaced.jsonl");
        for entry in entries {
            fsutil::append_line(&path, &serde_json::to_string(entry)?)?;
        }
        Ok(())
    }

    pub fn resurfaced(&self) -> Vec<Resurfaced> {
        self.device_dirs()
            .iter()
            .flat_map(|dir| read_jsonl::<Resurfaced>(&dir.join("resurfaced.jsonl")))
            .collect()
    }

    // -- Change detection ----------------------------------------------------------------------

    /// Classifies a changed path inside the store. Returns `None` for this device's own files
    /// (we already know about those) and for anything that isn't reading data.
    pub fn classify(&self, path: &Path) -> Option<StoreChange> {
        let rel = path.strip_prefix(&self.devices_dir).ok()?;
        let parts: Vec<&str> = rel
            .components()
            .map(|c| match c {
                Component::Normal(s) => s.to_str(),
                _ => None,
            })
            .collect::<Option<_>>()?;
        let (device, rest) = parts.split_first()?;
        if *device == self.device_id || !is_valid_device_id(device) {
            return None;
        }
        match rest {
            [BOOKS_DIR, file] => {
                let fp = file.strip_suffix(".json")?;
                fingerprint::is_valid(fp).then(|| StoreChange::Book(fp.to_owned()))
            }
            [COVERS_DIR, file] => {
                let fp = file.split_once('-')?.0;
                fingerprint::is_valid(fp).then(|| StoreChange::Book(fp.to_owned()))
            }
            [SESSIONS_DIR, file] if file.ends_with(".jsonl") => Some(StoreChange::Sessions),
            ["profile.json"] => Some(StoreChange::Profile),
            ["shelves.json"] => Some(StoreChange::Shelves),
            ["resurfaced.jsonl"] => Some(StoreChange::Resurfaced),
            [CATALOG_FILE] | [DEVICE_FILE] => Some(StoreChange::Catalog),
            [CARDS_DIR, file] => {
                let fp = file.strip_suffix(".jpg")?;
                fingerprint::is_valid(fp).then_some(StoreChange::Catalog)
            }
            _ => None,
        }
    }
}

/// Whether `rel` (a `/`-separated path inside the devices folder) is reading data that syncs
/// between devices. Paths from a sync service are checked with this before anything is written,
/// so a remote listing can't place files anywhere else. The session in progress stays local.
pub fn is_synced_file(rel: &str) -> bool {
    let parts: Vec<&str> = rel.split('/').collect();
    let Some((device, rest)) = parts.split_first() else {
        return false;
    };
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let fingerprinted =
        |file: &str, suffix: &str| file.strip_suffix(suffix).is_some_and(fingerprint::is_valid);
    is_valid_device_id(device)
        && match rest {
            [
                DEVICE_FILE | CATALOG_FILE | WANTED_FILE | "profile.json" | "shelves.json"
                | "resurfaced.jsonl",
            ] => true,
            [BOOKS_DIR, file] => fingerprinted(file, ".json"),
            [CARDS_DIR, file] => fingerprinted(file, ".jpg"),
            [COVERS_DIR, file] => file
                .strip_suffix(".jpg")
                .and_then(|stem| stem.split_once('-'))
                .is_some_and(|(fp, stamp)| fingerprint::is_valid(fp) && digits(stamp)),
            [SESSIONS_DIR, file] => file.strip_suffix(".jsonl").is_some_and(digits),
            _ => false,
        }
}

/// The size and modification time of every file other devices have written. Comparing two
/// snapshots finds what a sync tool delivered while nothing was watching the folder (on Android,
/// while the app was in the background).
#[cfg(any(mobile, test))]
pub type Snapshot = HashMap<PathBuf, (u64, Option<std::time::SystemTime>)>;

#[cfg(any(mobile, test))]
impl Store {
    pub fn snapshot(&self) -> Snapshot {
        let own = self.own_dir();
        self.device_dirs()
            .into_iter()
            .filter(|dir| *dir != own)
            .flat_map(|dir| walkdir::WalkDir::new(dir).max_depth(2))
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_type().is_file())
            .filter_map(|entry| {
                let meta = entry.metadata().ok()?;
                Some((entry.into_path(), (meta.len(), meta.modified().ok())))
            })
            .collect()
    }

    /// What changed between two snapshots. Cached book records that changed are reloaded.
    pub fn changes_between(&self, before: &Snapshot, after: &Snapshot) -> StoreChanges {
        let added_or_changed = after
            .iter()
            .filter(|(path, stamp)| before.get(*path) != Some(*stamp))
            .map(|(path, _)| path);
        let removed = before.keys().filter(|path| !after.contains_key(*path));
        let mut changes = StoreChanges::default();
        for path in added_or_changed.chain(removed) {
            if let Some(change) = self.classify(path) {
                changes.add(change);
            }
        }
        self.invalidate_books(&changes.books);
        changes
    }
}

/// Reads a JSON Lines file, skipping lines that don't parse (a sync tool may deliver a file
/// whose last line is still incomplete).
fn read_jsonl<T: serde::de::DeserializeOwned>(path: &Path) -> Vec<T> {
    let Ok(file) = fs::File::open(path) else {
        return vec![];
    };
    BufReader::new(file)
        .lines()
        .map_while(|line| line.ok())
        .filter(|line| !line.trim().is_empty())
        .filter_map(|line| serde_json::from_str(&line).ok())
        .collect()
}

/// The (proleptic Gregorian, UTC) year of a timestamp in ms since the epoch.
pub fn year_of(ms: i64) -> i32 {
    // Howard Hinnant's civil-from-days algorithm.
    let z = ms.div_euclid(86_400_000) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    i32::try_from(year).unwrap_or(i32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;
    use model::{Annotation, Stamped, YearlyGoal};

    const FP: &str = "0123456789abcdef0123456789abcdef";
    const LAPTOP: &str = "aaaaaaaaaaaaaaaa";
    const DESKTOP: &str = "bbbbbbbbbbbbbbbb";

    fn session(id: &str, start: i64) -> Session {
        Session {
            id: id.into(),
            book: FP.into(),
            start,
            end: start + 60_000,
            active_ms: 60_000,
            start_fraction: 0.1,
            end_fraction: 0.2,
            words: 0,
        }
    }

    fn highlight(id: &str, at: i64) -> Annotation {
        Annotation {
            id: id.into(),
            kind: "highlight".into(),
            cfi: "epubcfi(/6/2!/4,/1:0,/1:4)".into(),
            text: "Call".into(),
            color: Some("sky".into()),
            note: None,
            from_note: false,
            name: None,
            chapter: None,
            fraction: Some(0.1),
            created_at: at,
            updated_at: at,
            deleted: false,
        }
    }

    #[test]
    fn computes_years() {
        assert_eq!(year_of(0), 1970);
        assert_eq!(year_of(1_767_225_599_000), 2025); // 2025-12-31T23:59:59Z
        assert_eq!(year_of(1_767_225_600_000), 2026); // 2026-01-01T00:00:00Z
        assert_eq!(year_of(951_782_400_000), 2000); // 2000-02-29
        assert_eq!(year_of(-1), 1969);
    }

    #[test]
    fn a_damaged_record_is_set_aside_rather_than_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), LAPTOP, "Laptop").unwrap();
        let path = Store::book_file(&store.own_dir(), FP);
        fs::write(&path, b"{ \"annotations\": [").unwrap();
        store
            .update_book(FP, |r| {
                r.annotations.push(highlight("h1", 1));
                Ok(())
            })
            .unwrap();
        assert_eq!(store.book(FP).annotations.len(), 1);
        let kept: Vec<_> = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| *p != path)
            .collect();
        assert_eq!(kept.len(), 1);
        assert_eq!(fs::read(&kept[0]).unwrap(), b"{ \"annotations\": [");
        assert_eq!(store.books().len(), 1);
    }

    #[test]
    fn each_device_writes_only_its_own_folder_and_reads_merge_both() {
        let dir = tempfile::tempdir().unwrap();
        let laptop = Store::open(dir.path(), LAPTOP, "Laptop").unwrap();
        let desktop = Store::open(dir.path(), DESKTOP, "Desktop").unwrap();

        laptop
            .update_book(FP, |r| {
                r.annotations.push(highlight("h1", 1));
                Ok(())
            })
            .unwrap();
        desktop
            .update_book(FP, |r| {
                r.status = Some(Stamped {
                    value: "reading".into(),
                    updated_at: 5,
                });
                r.annotations.push(highlight("h2", 2));
                Ok(())
            })
            .unwrap();

        let laptop_file = dir
            .path()
            .join(".readlet/devices")
            .join(LAPTOP)
            .join("books")
            .join(format!("{FP}.json"));
        let on_disk: BookRecord = serde_json::from_slice(&fs::read(laptop_file).unwrap()).unwrap();
        assert_eq!(
            on_disk.annotations.len(),
            1,
            "the laptop file holds only the laptop's data"
        );

        laptop.invalidate_books(&[FP.to_owned()]);
        let merged = laptop.book(FP);
        assert_eq!(merged.annotations.len(), 2);
        assert_eq!(merged.status.unwrap().value, "reading");
        assert_eq!(laptop.books().len(), 1);
    }

    #[test]
    fn open_sessions_are_recovered_on_the_next_start() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), LAPTOP, "Laptop").unwrap();
        let start = 1_767_225_600_000;
        store.checkpoint_session(&session("s1", start)).unwrap();
        assert!(store.sessions(0).is_empty());

        // The app quit without finishing the session.
        drop(store);
        let store = Store::open(dir.path(), LAPTOP, "Laptop").unwrap();
        let sessions = store.sessions(0);
        assert_eq!(sessions.len(), 1);
        assert!(
            dir.path()
                .join(".readlet/devices")
                .join(LAPTOP)
                .join("sessions/2026.jsonl")
                .exists()
        );
        assert!(
            !dir.path()
                .join(".readlet/devices")
                .join(LAPTOP)
                .join("sessions/open.json")
                .exists()
        );
    }

    #[test]
    fn sessions_are_filtered_by_time_and_survive_a_torn_line() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), LAPTOP, "Laptop").unwrap();
        store.finish_session(&session("old", 1_000)).unwrap();
        store
            .finish_session(&session("new", 1_767_225_600_000))
            .unwrap();
        let log = dir
            .path()
            .join(".readlet/devices")
            .join(LAPTOP)
            .join("sessions/2026.jsonl");
        let mut text = fs::read_to_string(&log).unwrap();
        text.push_str("{\"id\":\"torn\",\"bo");
        fs::write(&log, text).unwrap();

        let ids: Vec<String> = store
            .sessions(1_700_000_000_000)
            .into_iter()
            .map(|s| s.id)
            .collect();
        assert_eq!(ids, ["new"]);
        assert_eq!(store.sessions(0).len(), 2);
    }

    #[test]
    fn profile_and_shelves_merge_across_devices() {
        let dir = tempfile::tempdir().unwrap();
        let laptop = Store::open(dir.path(), LAPTOP, "Laptop").unwrap();
        let desktop = Store::open(dir.path(), DESKTOP, "Desktop").unwrap();
        laptop
            .update_profile(|p| {
                p.daily_minutes = Some(Stamped {
                    value: 30,
                    updated_at: 1,
                })
            })
            .unwrap();
        desktop
            .update_profile(|p| {
                p.yearly_goal = Some(Stamped {
                    value: YearlyGoal {
                        unit: "books".into(),
                        target: 24,
                    },
                    updated_at: 2,
                })
            })
            .unwrap();
        let profile = laptop.profile();
        assert_eq!(profile.daily_minutes.unwrap().value, 30);
        assert_eq!(profile.yearly_goal.unwrap().value.target, 24);

        desktop
            .put_shelf(Shelf {
                id: "s".into(),
                name: "Poetry".into(),
                books: vec![FP.into()],
                updated_at: 1,
                deleted: false,
            })
            .unwrap();
        assert_eq!(laptop.shelves()[0].books, vec![FP.to_owned()]);
    }

    #[test]
    fn classifies_changes_from_other_devices_only() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), LAPTOP, "Laptop").unwrap();
        let devices = dir.path().join(".readlet/devices");
        let other = devices.join(DESKTOP);
        assert_eq!(
            store.classify(&other.join("books").join(format!("{FP}.json"))),
            Some(StoreChange::Book(FP.into()))
        );
        assert_eq!(
            store.classify(&other.join("sessions/2026.jsonl")),
            Some(StoreChange::Sessions)
        );
        assert_eq!(
            store.classify(&other.join("profile.json")),
            Some(StoreChange::Profile)
        );
        assert_eq!(store.classify(&other.join("sessions/open.json")), None);
        assert_eq!(store.classify(&other.join("books/.x.json.12.tmp")), None);
        assert_eq!(
            store.classify(&devices.join(LAPTOP).join("profile.json")),
            None
        );
        assert_eq!(store.classify(&dir.path().join("book.epub")), None);
        assert_eq!(
            store.classify(&other.join("covers").join(format!("{FP}-17.jpg"))),
            Some(StoreChange::Book(FP.into()))
        );
    }

    #[test]
    fn cover_paths_from_records_are_checked() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), LAPTOP, "Laptop").unwrap();
        let (rel, path) = store.new_cover_path(FP, 42);
        assert_eq!(store.cover_file(FP, &rel), Some(path.clone()));
        let other = format!("{DESKTOP}/covers/{FP}-7.jpg");
        assert!(store.cover_file(FP, &other).is_some());
        for bad in [
            format!("../{LAPTOP}/covers/{FP}-7.jpg"),
            format!("{LAPTOP}/books/{FP}-7.jpg"),
            format!("{LAPTOP}/covers/{FP}-x.jpg"),
            format!("{LAPTOP}/covers/{FP}-7.png"),
            format!("{LAPTOP}/covers/../../{FP}-7.jpg"),
        ] {
            assert_eq!(store.cover_file(FP, &bad), None, "{bad}");
        }

        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"jpeg").unwrap();
        store.remove_own_cover(FP, &rel);
        assert!(!path.exists());
    }

    #[test]
    fn snapshots_find_what_other_devices_changed() {
        let dir = tempfile::tempdir().unwrap();
        let phone = Store::open(dir.path(), LAPTOP, "Phone").unwrap();
        let desktop = Store::open(dir.path(), DESKTOP, "Desktop").unwrap();
        let before = phone.snapshot();
        assert!(phone.book(FP).annotations.is_empty());

        // Our own writes aren't reported; theirs are, and the cached record is refreshed.
        phone.update_profile(|p| p.daily_minutes = None).unwrap();
        desktop
            .update_book(FP, |r| {
                r.annotations.push(highlight("h1", 1));
                Ok(())
            })
            .unwrap();
        desktop
            .put_shelf(Shelf {
                id: "s1".into(),
                name: "Poetry".into(),
                books: vec![],
                updated_at: 1,
                deleted: false,
            })
            .unwrap();
        let after = phone.snapshot();
        let changes = phone.changes_between(&before, &after);
        assert_eq!(changes.books, vec![FP.to_owned()]);
        assert!(changes.shelves && !changes.profile && !changes.sessions);
        assert_eq!(phone.book(FP).annotations.len(), 1);

        assert!(phone.changes_between(&after, &phone.snapshot()).is_empty());
    }

    #[test]
    fn keeps_each_devices_position_apart() {
        let dir = tempfile::tempdir().unwrap();
        let laptop = Store::open(dir.path(), LAPTOP, "Laptop").unwrap();
        let phone = Store::open(dir.path(), DESKTOP, "Pixel 8").unwrap();
        let at = |fraction: f64, updated_at: i64| {
            move |r: &mut BookRecord| {
                r.progress = Some(Progress {
                    cfi: "epubcfi(/6/2)".into(),
                    fraction,
                    label: None,
                    updated_at,
                });
                Ok(())
            }
        };
        laptop.update_book(FP, at(0.2, 10)).unwrap();
        phone.update_book(FP, at(0.5, 20)).unwrap();
        let positions = laptop.positions(FP);
        let summary: Vec<_> = positions
            .iter()
            .map(|p| (p.device.name.as_str(), p.own, p.progress.fraction))
            .collect();
        assert_eq!(summary, [("Pixel 8", false, 0.5), ("Laptop", true, 0.2)]);
        assert!(
            laptop
                .positions("ffffffffffffffffffffffffffffffff")
                .is_empty()
        );
    }

    #[test]
    fn starting_a_book_over_leaves_earlier_places_behind() {
        let dir = tempfile::tempdir().unwrap();
        let laptop = Store::open(dir.path(), LAPTOP, "Laptop").unwrap();
        let place = |at| Progress {
            cfi: "epubcfi(/6/2)".into(),
            fraction: 1.0,
            label: None,
            updated_at: at,
        };
        laptop
            .update_book(FP, |r| {
                r.progress = Some(place(5));
                r.status = Some(Stamped {
                    value: "finished".into(),
                    updated_at: 5,
                });
                Ok(())
            })
            .unwrap();
        assert_eq!(laptop.positions(FP).len(), 1);

        let again = readings::set_status(&laptop.book(FP), "reading", 9, "r2", |_| None).unwrap();
        let saved = laptop.save_readings(FP, again).unwrap();
        assert_eq!(saved.readings.len(), 2);
        assert!(saved.progress.is_none());
        assert!(laptop.positions(FP).is_empty());

        laptop
            .update_book(FP, |r| {
                r.progress = Some(place(10));
                Ok(())
            })
            .unwrap();
        assert_eq!(laptop.positions(FP).len(), 1);
        // What was saved reads back the same.
        laptop.invalidate_books(&[FP.to_owned()]);
        assert_eq!(laptop.book(FP).readings, saved.readings);
    }

    #[test]
    fn names_devices_and_renames_this_one() {
        let dir = tempfile::tempdir().unwrap();
        let laptop = Store::open(dir.path(), LAPTOP, "fedora").unwrap();
        Store::open(dir.path(), DESKTOP, "Pixel 8").unwrap();
        laptop.rename_device("Laptop").unwrap();
        let names: Vec<_> = laptop.devices().into_iter().map(|d| d.name).collect();
        assert_eq!(names, ["Laptop", "Pixel 8"]);
    }

    #[test]
    fn catalogs_are_written_only_when_they_change() {
        let dir = tempfile::tempdir().unwrap();
        let laptop = Store::open(dir.path(), LAPTOP, "Laptop").unwrap();
        let phone = Store::open(dir.path(), DESKTOP, "Pixel 8").unwrap();
        let doc = serde_json::json!({ "books": { FP: { "title": "Dune" } } });
        assert!(phone.write_catalog(&doc).unwrap());
        assert!(!phone.write_catalog(&doc).unwrap());
        let others: Vec<(Device, Value)> = laptop.other_catalogs();
        assert_eq!(others.len(), 1);
        assert_eq!(others[0].0.name, "Pixel 8");
        assert_eq!(others[0].1["books"][FP]["title"], "Dune");
        assert!(phone.other_catalogs::<Value>().is_empty());

        let card = phone.own_card_path(FP);
        fs::create_dir_all(card.parent().unwrap()).unwrap();
        fs::write(&card, b"jpeg").unwrap();
        assert_eq!(phone.own_card_fingerprints(), [FP]);
        assert_eq!(laptop.card_cover(FP), Some(card));
        assert_eq!(
            laptop.classify(
                &dir.path()
                    .join(".readlet/devices")
                    .join(DESKTOP)
                    .join("catalog.json")
            ),
            Some(StoreChange::Catalog)
        );
    }

    #[test]
    fn knows_which_files_sync() {
        for synced in [
            format!("{LAPTOP}/books/{FP}.json"),
            format!("{LAPTOP}/covers/{FP}-17.jpg"),
            format!("{LAPTOP}/cards/{FP}.jpg"),
            format!("{LAPTOP}/sessions/2026.jsonl"),
            format!("{LAPTOP}/device.json"),
            format!("{LAPTOP}/catalog.json"),
            format!("{LAPTOP}/shelves.json"),
        ] {
            assert!(is_synced_file(&synced), "{synced}");
        }
        for local in [
            format!("{LAPTOP}/sessions/open.json"),
            format!("{LAPTOP}/books/.{FP}.json.12.tmp"),
            format!("{LAPTOP}/books/../../{FP}.json"),
            format!("../{LAPTOP}/profile.json"),
            format!("{LAPTOP}/notes.txt"),
            format!("{LAPTOP}/covers/{FP}-x.jpg"),
            "not-a-device/profile.json".to_owned(),
            String::new(),
        ] {
            assert!(!is_synced_file(&local), "{local}");
        }
    }

    #[test]
    fn writes_the_device_name() {
        let dir = tempfile::tempdir().unwrap();
        Store::open(dir.path(), LAPTOP, "Laptop").unwrap();
        let device: serde_json::Value = serde_json::from_slice(
            &fs::read(
                dir.path()
                    .join(".readlet/devices")
                    .join(LAPTOP)
                    .join("device.json"),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(device["name"], "Laptop");
    }

    #[test]
    fn logs_resurfaced_highlights() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path(), LAPTOP, "Laptop").unwrap();
        store
            .log_resurfaced(&[Resurfaced {
                highlight: "h1".into(),
                day: "2026-10-22".into(),
            }])
            .unwrap();
        assert_eq!(store.resurfaced().len(), 1);
    }
}
