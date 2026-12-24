//! Syncing reading data through a cloud folder the reader connects: kDrive, for now.
//! `.readlet/devices/` travels (`mirror`), and books only when the reader asks for one that
//! another device has (`parcels`).
//!
//! A worker thread does the passes:
//! - a full pass (push this device's changes, pull the others') when the app starts or comes back
//!   to the foreground, when the reader asks, and every few minutes;
//! - a push of whatever this device changed, every minute (it costs nothing when nothing did),
//!   and when a phone app goes to the background.
//!
//! After a full pass, books that were asked for are sent and fetched on a thread of their own, so
//! a large one doesn't hold up the reading data.
//!
//! The token is kept by `secret`, the folder in this device's settings, and what each file looked
//! like when it last moved in the app's data folder (`SavedState`).

pub mod kdrive;
pub mod mirror;
pub mod parcels;
pub mod secret;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::error::{Error, Result};
use crate::fsutil;
use crate::library::Library;
use crate::state::{AppState, events};
use crate::store::{DEVICES_DIR, Store, Wanted};
use kdrive::{KDrive, KDriveFolder};
use mirror::{MirrorState, Remote};
use parcels::{Parcel, Plan};

const PUSH_EVERY: Duration = Duration::from_secs(60);
const FULL_EVERY: Duration = Duration::from_secs(3 * 60);
/// How often to look for a book the reader asked for, while they may be watching for it.
const WAITING_EVERY: Duration = Duration::from_secs(30);
const WATCHED_FOR_MS: i64 = 10 * 60 * 1000;
/// How often a book is tried before giving up on it.
const BOOK_TRIES: u32 = 3;
/// A refresh (the window regaining focus, a book being opened) is skipped if a full pass was
/// this recent.
const FRESH_ENOUGH: Duration = Duration::from_secs(30);
const MAX_BACKOFF: Duration = Duration::from_secs(30 * 60);
/// The folder Readlet makes in the reader's private kDrive folder.
const KDRIVE_FOLDER: &str = "Readlet";

/// Where reading data syncs to, as this device's settings keep it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "service", rename_all = "camelCase")]
pub enum SyncConfig {
    #[serde(rename = "kdrive", rename_all = "camelCase")]
    KDrive {
        drive_id: u64,
        /// The folder mirroring `.readlet/devices/`.
        folder_id: u64,
        /// Where that is, for showing: "Private › Readlet".
        label: String,
    },
}

/// How sync is doing, as the UI shows it.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    /// "kDrive" once a service is connected.
    pub service: Option<&'static str>,
    pub folder: Option<String>,
    pub syncing: bool,
    pub last_synced_at: Option<i64>,
    pub error: Option<String>,
    /// The service turned the token down: connecting again is the way out.
    pub needs_reconnect: bool,
}

/// A book this device asked the others for, as the UI shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WantedBook {
    pub fingerprint: String,
    pub asked_at: i64,
    /// It's being downloaded.
    pub arriving: bool,
}

/// What the mirror knew after the last pass, in the app's data folder.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedState {
    /// Which folder, library and device this is about: a change of any starts over.
    key: String,
    last_synced_at: Option<i64>,
    #[serde(flatten)]
    mirror: MirrorState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pass {
    Full,
    Push,
}

enum Trigger {
    Full,
    /// A full pass unless one happened moments ago.
    Refresh,
    /// Sent when a phone app goes to the background.
    #[cfg_attr(desktop, allow(dead_code))]
    Push,
    Stop,
}

pub struct SyncService {
    state_path: PathBuf,
    status: Mutex<SyncStatus>,
    worker: Mutex<Option<Sender<Trigger>>>,
    /// False while a phone app is in the background, where nothing runs on a timer.
    foreground: AtomicBool,
    /// The token, once read from the keyring.
    token: Mutex<Option<String>>,
    /// Whether books are being sent or fetched.
    exchanging: AtomicBool,
    /// The book being downloaded.
    arriving: Mutex<Option<String>>,
    /// How often sending or fetching each book has failed.
    book_failures: Mutex<HashMap<String, u32>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

fn status_of(config: Option<&SyncConfig>) -> SyncStatus {
    match config {
        Some(SyncConfig::KDrive { label, .. }) => SyncStatus {
            service: Some("kDrive"),
            folder: Some(label.clone()),
            ..SyncStatus::default()
        },
        None => SyncStatus::default(),
    }
}

impl SyncService {
    pub fn new(state_path: PathBuf, config: Option<&SyncConfig>) -> Self {
        let mut status = status_of(config);
        status.last_synced_at = Self::read_saved(&state_path).last_synced_at;
        Self {
            state_path,
            status: Mutex::new(status),
            worker: Mutex::new(None),
            foreground: AtomicBool::new(true),
            token: Mutex::new(None),
            exchanging: AtomicBool::new(false),
            arriving: Mutex::new(None),
            book_failures: Mutex::new(HashMap::new()),
        }
    }

    pub fn status(&self) -> SyncStatus {
        lock(&self.status).clone()
    }

    fn update_status(&self, app: &AppHandle, change: impl FnOnce(&mut SyncStatus)) {
        let status = {
            let mut status = lock(&self.status);
            let before = status.clone();
            change(&mut status);
            if *status == before {
                return;
            }
            status.clone()
        };
        let _ = app.emit(events::SYNC_STATUS, status);
    }

    /// Starts the worker if sync is set up and it isn't running, and asks for a full pass.
    pub fn start(&self, app: &AppHandle) {
        if app.state::<AppState>().settings().sync.is_none() {
            return;
        }
        let mut worker = lock(&self.worker);
        if worker.is_none() {
            let (send, receive) = mpsc::channel();
            let app = app.clone();
            let spawned = std::thread::Builder::new()
                .name("sync".into())
                .spawn(move || work(&app, &receive));
            match spawned {
                Ok(_) => *worker = Some(send),
                Err(e) => log::error!("couldn't start syncing: {e}"),
            }
        }
        if let Some(worker) = worker.as_ref() {
            let _ = worker.send(Trigger::Full);
        }
    }

    fn send(&self, trigger: Trigger) {
        if let Some(worker) = lock(&self.worker).as_ref() {
            let _ = worker.send(trigger);
        }
    }

    /// A full pass, now. Books that were given up on get another chance.
    pub fn sync_now(&self) {
        lock(&self.book_failures).clear();
        self.send(Trigger::Full);
    }

    /// A full pass, unless one just happened: for moments the reader may be expecting news from
    /// their other devices (opening a book, coming back to the window).
    pub fn refresh(&self) {
        self.send(Trigger::Refresh);
    }

    /// The app is going to the background (or coming back). Going, what changed goes up while
    /// it still can; back, a full pass catches up.
    #[cfg(mobile)]
    pub fn set_foreground(&self, foreground: bool) {
        self.foreground.store(foreground, Ordering::SeqCst);
        self.send(if foreground {
            Trigger::Full
        } else {
            Trigger::Push
        });
    }

    /// Connects kDrive: checks the token on the drive, makes Readlet's folder in the reader's
    /// private folder, keeps the token and starts syncing. `drive` is the drive's address or
    /// number. An empty `token` means the one kept from before.
    pub fn connect_kdrive(&self, app: &AppHandle, token: &str, drive: &str) -> Result<SyncStatus> {
        let saved;
        let token = match token.trim() {
            "" => {
                saved = secret::get(app, secret::KDRIVE_TOKEN)?
                    .ok_or_else(|| Error::invalid("Paste your kDrive token."))?;
                saved.as_str()
            }
            token => token,
        };
        if token.len() > 4096 || token.chars().any(char::is_whitespace) {
            return Err(Error::invalid("That doesn't look like a kDrive token."));
        }
        let drive_id = kdrive::parse_drive_id(drive).ok_or_else(|| {
            Error::invalid("Paste your kDrive's address from the browser, or the drive's number.")
        })?;
        let kdrive = KDrive::new(token, drive_id);
        let private = kdrive.private_space()?;
        let folder = kdrive.find_or_make_dir(private.id, KDRIVE_FOLDER)?;
        let devices = kdrive.find_or_make_dir(folder.id, DEVICES_DIR)?;
        secret::set(app, secret::KDRIVE_TOKEN, token)?;
        *lock(&self.token) = Some(token.to_owned());

        let config = SyncConfig::KDrive {
            drive_id,
            folder_id: devices.id,
            label: format!("{} › {KDRIVE_FOLDER}", private.name),
        };
        let state = app.state::<AppState>();
        {
            let mut settings = state.settings();
            settings.sync = Some(config.clone());
            state.save_settings(&settings)?;
        }
        self.update_status(app, |status| *status = status_of(Some(&config)));
        self.start(app);
        Ok(self.status())
    }

    /// Stops syncing. The token stays, for connecting again without making a new one, and so
    /// does what's in the cloud folder and in the library.
    pub fn disconnect(&self, app: &AppHandle) -> Result<SyncStatus> {
        if let Some(worker) = lock(&self.worker).take() {
            let _ = worker.send(Trigger::Stop);
        }
        *lock(&self.token) = None;
        let state = app.state::<AppState>();
        {
            let mut settings = state.settings();
            settings.sync = None;
            state.save_settings(&settings)?;
        }
        let _ = std::fs::remove_file(&self.state_path);
        self.update_status(app, |status| *status = SyncStatus::default());
        Ok(self.status())
    }

    /// Whether this device keeps a kDrive token from before.
    pub fn has_saved_token(&self, app: &AppHandle) -> Result<bool> {
        Ok(secret::get(app, secret::KDRIVE_TOKEN)?.is_some())
    }

    /// Removes the kept token. Only while sync is off: it's in use otherwise.
    pub fn forget_token(&self, app: &AppHandle) -> Result<()> {
        if app.state::<AppState>().settings().sync.is_some() {
            return Err(Error::invalid("Turn sync off first."));
        }
        *lock(&self.token) = None;
        secret::delete(app, secret::KDRIVE_TOKEN)
    }

    fn token(&self, app: &AppHandle) -> Result<String> {
        let mut cached = lock(&self.token);
        if let Some(token) = cached.as_ref() {
            return Ok(token.clone());
        }
        let token = secret::get(app, secret::KDRIVE_TOKEN)?.ok_or_else(|| {
            Error::Unauthorized("The kDrive token is missing on this device. Connect again.".into())
        })?;
        *cached = Some(token.clone());
        Ok(token)
    }

    fn read_saved(path: &Path) -> SavedState {
        fsutil::read_json(path).ok().flatten().unwrap_or_default()
    }

    /// One pass. What moved is remembered even when the pass stops part way.
    fn pass(&self, app: &AppHandle, pass: Pass) -> Result<()> {
        let state = app.state::<AppState>();
        let Some(SyncConfig::KDrive {
            drive_id,
            folder_id,
            ..
        }) = state.settings().sync.clone()
        else {
            return Ok(());
        };
        // Nothing to sync until there's a library; it'll be along.
        let Ok(library) = state.library() else {
            return Ok(());
        };
        let token = self.token(app)?;
        state.refresh_cards();

        let store = &library.store;
        let key = format!(
            "kdrive:{drive_id}:{folder_id}:{}:{}",
            store.device_id(),
            library.root.display()
        );
        let mut saved = Self::read_saved(&self.state_path);
        if saved.key != key {
            saved = SavedState {
                key,
                ..SavedState::default()
            };
        }
        let before = saved.mirror.clone();
        let mut remote = KDriveFolder::new(KDrive::new(&token, drive_id), folder_id);
        let (dir, own) = (store.devices_dir(), store.device_id());
        // Known before the listing: one made while books were on the move is out of date for them.
        let exchanging = self.exchanging.load(Ordering::SeqCst);
        let mut listing = None;
        let result = match pass {
            Pass::Full => remote.listing().and_then(|files| {
                let files = &*listing.insert(files);
                mirror::sync(dir, own, &mut saved.mirror, &mut remote, files).map(|m| m.pulled)
            }),
            Pass::Push => {
                mirror::push(dir, own, &mut saved.mirror, &mut remote, None).map(|_| Vec::new())
            }
        };
        let moved = saved.mirror != before;
        if result.is_ok() && (pass == Pass::Full || moved) {
            saved.last_synced_at = Some(fsutil::now_ms());
        }
        if moved || (result.is_ok() && pass == Pass::Full) {
            fsutil::write_json(&self.state_path, &saved)
                .unwrap_or_else(|e| log::warn!("couldn't save the sync state: {e}"));
        }
        let pulled = result?;
        if !pulled.is_empty() {
            state.synced_files(app, &pulled);
        }
        let last = saved.last_synced_at;
        self.update_status(app, |status| {
            status.last_synced_at = last;
            status.error = None;
            status.needs_reconnect = false;
        });
        if let Some(listing) = listing.filter(|_| !exchanging) {
            self.drop_wanted_here(app, store)?;
            let wanted = store.wanted().into_keys().collect();
            let mut plan = parcels::plan(own, &listing, &wanted, &store.wanted_elsewhere(), |fp| {
                state.index().contains(fp).unwrap_or(false)
            });
            {
                let failures = lock(&self.book_failures);
                plan.send
                    .retain(|fp| failures.get(fp).is_none_or(|n| *n < BOOK_TRIES));
            }
            self.start_exchange(app, &library, remote, plan);
        }
        Ok(())
    }

    // -- Books asked for (`parcels`) -----------------------------------------------------------

    /// The books this device is waiting for.
    pub fn wanted(&self, store: &Store) -> Vec<WantedBook> {
        let arriving = lock(&self.arriving).clone();
        store
            .wanted()
            .into_iter()
            .map(|(fingerprint, wanted)| WantedBook {
                arriving: arriving.as_ref() == Some(&fingerprint),
                asked_at: wanted.asked_at,
                fingerprint,
            })
            .collect()
    }

    fn wanted_changed(&self, app: &AppHandle, store: &Store) {
        let _ = app.emit(events::WANTED, self.wanted(store));
    }

    /// Asks the other devices for a book, to be called `name` here. One that has it sends it the
    /// next time Readlet is open there.
    pub fn ask_for(&self, store: &Store, fingerprint: &str, name: String) -> Result<()> {
        let asked_at = fsutil::now_ms();
        store.change_wanted(|books| {
            books.insert(fingerprint.to_owned(), Wanted { asked_at, name });
        })?;
        self.sync_now();
        Ok(())
    }

    pub fn stop_asking_for(&self, store: &Store, fingerprint: &str) -> Result<()> {
        store.change_wanted(|books| {
            books.remove(fingerprint);
        })?;
        self.sync_now();
        Ok(())
    }

    /// Stops asking for books that turned up in the library some other way.
    fn drop_wanted_here(&self, app: &AppHandle, store: &Store) -> Result<()> {
        let state = app.state::<AppState>();
        let mut here = Vec::new();
        for fp in store.wanted().into_keys() {
            if state.index().contains(&fp)? {
                here.push(fp);
            }
        }
        if !here.is_empty() {
            store.change_wanted(|books| books.retain(|fp, _| !here.contains(fp)))?;
            self.wanted_changed(app, store);
        }
        Ok(())
    }

    fn start_exchange(
        &self,
        app: &AppHandle,
        library: &Arc<Library>,
        remote: KDriveFolder,
        plan: Plan,
    ) {
        if plan.is_empty() || self.exchanging.swap(true, Ordering::SeqCst) {
            return;
        }
        let (app, library) = (app.clone(), library.clone());
        let spawned = std::thread::Builder::new()
            .name("parcels".into())
            .spawn(move || {
                let service = &app.state::<AppState>().sync;
                service.exchange(&app, &library, remote, plan);
                service.exchanging.store(false, Ordering::SeqCst);
            });
        if let Err(e) = spawned {
            log::error!("couldn't start sending and fetching books: {e}");
            self.exchanging.store(false, Ordering::SeqCst);
        }
    }

    fn exchange(&self, app: &AppHandle, library: &Library, mut remote: KDriveFolder, plan: Plan) {
        let state = app.state::<AppState>();
        for file in &plan.clear {
            if let Err(e) = remote.remove(file) {
                log::warn!("couldn't clear a sent book from the cloud: {e}");
            }
        }
        // Turning sync off, or choosing another folder, stops before the next book.
        let on = || {
            state.settings().sync.is_some()
                && state.library().is_ok_and(|now| now.root == library.root)
        };
        for parcel in plan.fetch {
            if on() {
                self.fetch_book(app, library, &parcel, &mut remote);
            }
        }
        for fp in plan.send {
            // Taken back while the others were on their way.
            if !on() || !library.store.wanted_elsewhere().contains(&fp) {
                continue;
            }
            let sent = state.book_path(&fp).and_then(|(path, format)| {
                parcels::send(library.store.device_id(), &fp, &path, format, &mut remote)
            });
            match sent {
                Ok(()) => log::info!("sent book {fp} to another device"),
                Err(e) if self.book_failed(&fp, &e) => {
                    let _ = app.emit(
                        events::BOOK_FAILED,
                        format!(
                            "Couldn’t send {} to your other device: {e}",
                            title(&state, &fp)
                        ),
                    );
                }
                Err(_) => {}
            }
        }
    }

    fn fetch_book(
        &self,
        app: &AppHandle,
        library: &Library,
        parcel: &Parcel,
        remote: &mut KDriveFolder,
    ) {
        let state = app.state::<AppState>();
        let (store, fp) = (&library.store, &parcel.fingerprint);
        let Some(Wanted { name, .. }) = store.wanted().remove(fp) else {
            return;
        };
        *lock(&self.arriving) = Some(fp.clone());
        self.wanted_changed(app, store);
        let fetched = parcels::fetch(library, parcel, &name, &state.paths.downloads, remote);
        *lock(&self.arriving) = None;
        match fetched {
            Ok(added) => {
                lock(&self.book_failures).remove(fp);
                if added {
                    // The UI hears about it with the scan, once the book is there to open.
                    state.request_scan(app);
                    return;
                }
            }
            Err(e) => {
                if self.book_failed(fp, &e) {
                    let _ = store.change_wanted(|books| {
                        books.remove(fp);
                    });
                    let _ = app.emit(events::BOOK_FAILED, format!("Couldn’t get “{name}”: {e}"));
                }
            }
        }
        self.wanted_changed(app, store);
    }

    /// Counts a failed try at sending or fetching a book, and says whether it was the last one.
    fn book_failed(&self, fp: &str, e: &Error) -> bool {
        log::warn!("couldn't move book {fp}: {e}");
        // A phone going to the background cuts transfers off; that's not the book's fault.
        if !self.foreground.load(Ordering::SeqCst) {
            return false;
        }
        let mut failures = lock(&self.book_failures);
        let count = failures.entry(fp.to_owned()).or_default();
        *count += 1;
        *count == BOOK_TRIES
    }

    /// How long until the next full pass.
    fn full_every(&self, app: &AppHandle) -> Duration {
        let since = fsutil::now_ms() - WATCHED_FOR_MS;
        let watching = app
            .state::<AppState>()
            .library()
            .is_ok_and(|l| l.store.wanted().values().any(|w| w.asked_at > since));
        if watching { WAITING_EVERY } else { FULL_EVERY }
    }
}

/// A book's title in quotes, for a message.
fn title(state: &AppState, fp: &str) -> String {
    let title = state.index().book(fp).ok().flatten();
    match title.and_then(|book| book.metadata.title) {
        Some(title) => format!("“{title}”"),
        None => "a book".into(),
    }
}

/// How long to wait after `failures` failed passes in a row.
fn backoff(failures: u32) -> Duration {
    FULL_EVERY
        .saturating_mul(1 << failures.min(8))
        .min(MAX_BACKOFF)
}

/// The worker: waits for triggers and timers, and does the passes.
fn work(app: &AppHandle, triggers: &Receiver<Trigger>) {
    let state = app.state::<AppState>();
    let service = &state.sync;
    let mut next_full = Instant::now();
    let mut last_full: Option<Instant> = None;
    let mut failures = 0;
    // A rejected token waits for the reader to connect again, or to press "Sync now".
    let mut blocked = false;
    loop {
        let wait = next_full
            .saturating_duration_since(Instant::now())
            .min(PUSH_EVERY);
        let mut pass = match triggers.recv_timeout(wait) {
            Ok(Trigger::Stop) | Err(RecvTimeoutError::Disconnected) => return,
            Ok(Trigger::Full) => Some(Pass::Full),
            Ok(Trigger::Refresh) => {
                let fresh = last_full.is_some_and(|at| at.elapsed() < FRESH_ENOUGH);
                // While failing, the backoff decides: "Sync now" still goes ahead.
                (!fresh && !blocked && failures == 0).then_some(Pass::Full)
            }
            Ok(Trigger::Push) => Some(Pass::Push),
            Err(RecvTimeoutError::Timeout) => {
                let due = Instant::now() >= next_full;
                let idle = blocked || !service.foreground.load(Ordering::SeqCst);
                match (idle, due, failures) {
                    (true, _, _) => None,
                    (false, true, _) => Some(Pass::Full),
                    // While failing, wait for the backoff rather than pushing every minute.
                    (false, false, 0) => Some(Pass::Push),
                    (false, false, _) => None,
                }
            }
        };
        // Triggers that queued up meanwhile are covered by this pass.
        while let Ok(trigger) = triggers.try_recv() {
            match trigger {
                Trigger::Stop => return,
                Trigger::Full | Trigger::Refresh => pass = Some(Pass::Full),
                Trigger::Push => pass = pass.or(Some(Pass::Push)),
            }
        }
        let Some(pass) = pass else { continue };

        if pass == Pass::Full {
            service.update_status(app, |status| status.syncing = true);
        }
        let result = service.pass(app, pass);
        // Together with how it went, so the UI knows by the time it hears the pass is over.
        match result {
            Ok(()) => {
                service.update_status(app, |status| status.syncing = false);
                failures = 0;
                blocked = false;
                if pass == Pass::Full {
                    last_full = Some(Instant::now());
                    next_full = Instant::now() + service.full_every(app);
                }
            }
            Err(e) => {
                log::warn!("sync failed: {e}");
                let reconnect = matches!(e, Error::Unauthorized(_) | Error::Secrets(_));
                blocked = reconnect;
                failures += 1;
                next_full = Instant::now() + backoff(failures);
                let message = e.to_string();
                service.update_status(app, |status| {
                    status.syncing = false;
                    status.error = Some(message);
                    status.needs_reconnect = reconnect;
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backs_off_up_to_half_an_hour() {
        assert_eq!(backoff(1), Duration::from_secs(6 * 60));
        assert_eq!(backoff(2), Duration::from_secs(12 * 60));
        assert_eq!(backoff(9), MAX_BACKOFF);
    }

    #[test]
    fn settings_keep_the_service_by_name() {
        let config = SyncConfig::KDrive {
            drive_id: 42,
            folder_id: 7,
            label: "Private › Readlet".into(),
        };
        let json = serde_json::to_value(&config).unwrap();
        assert_eq!(json["service"], "kdrive");
        assert_eq!(json["driveId"], 42);
        assert_eq!(serde_json::from_value::<SyncConfig>(json).unwrap(), config);
    }
}
