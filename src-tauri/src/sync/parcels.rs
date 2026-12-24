//! "Get this book": sending a book file from the device that has it to the one that asked.
//!
//! Books don't sync, so a device that wants one says so in its `wanted.json`, which travels with
//! its reading data. A device that has the book answers by putting it in its cloud folder, as
//! `<device>/parcels/<fingerprint>.<format>`; the one that asked downloads it, adds it to its
//! library and stops wanting it, and then the sender clears the parcel away. Parcels are only
//! ever in the cloud: `mirror` doesn't take them for reading data, so no other device gets them.
//!
//! All of it follows from what's wanted and what's in the cloud, so a transfer that was cut short
//! is simply done again.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;

use super::mirror::{Remote, RemoteFile};
use crate::error::{Error, Result};
use crate::library::formats::BookFormat;
use crate::library::{Library, fingerprint};
use crate::settings::is_valid_device_id;

const PARCELS_DIR: &str = "parcels";
/// The largest book that's sent. kDrive takes up to 1 GB in one go.
pub const MAX_BOOK_BYTES: u64 = 500 * 1000 * 1000;

/// A book waiting in the cloud.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Parcel {
    pub fingerprint: String,
    pub format: BookFormat,
    pub file: RemoteFile,
}

/// What there is to do for books that were asked for.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Plan {
    /// Books this device asked for that have arrived.
    pub fetch: Vec<Parcel>,
    /// Books of this device that others asked for and nobody has sent yet.
    pub send: Vec<String>,
    /// This device's parcels that nobody is waiting for any more.
    pub clear: Vec<RemoteFile>,
}

impl Plan {
    pub fn is_empty(&self) -> bool {
        self == &Self::default()
    }
}

/// The device a path in the cloud folder belongs to and the parcel it is, if it's one.
fn parcel_at<'a>(rel: &'a str, file: &RemoteFile) -> Option<(&'a str, Parcel)> {
    let [device, PARCELS_DIR, name] = rel.split('/').collect::<Vec<_>>()[..] else {
        return None;
    };
    let (fp, format) = name.split_once('.')?;
    let parcel = Parcel {
        fingerprint: fp.to_owned(),
        format: BookFormat::parse(format)?,
        file: file.clone(),
    };
    (is_valid_device_id(device) && fingerprint::is_valid(fp)).then_some((device, parcel))
}

/// What to do, given the cloud folder's `listing`, the books this device wants (`wanted`) and
/// has (`has`), and those the others want.
pub fn plan(
    own: &str,
    listing: &BTreeMap<String, RemoteFile>,
    wanted: &HashSet<String>,
    wanted_elsewhere: &HashSet<String>,
    has: impl Fn(&str) -> bool,
) -> Plan {
    let mut plan = Plan::default();
    let mut there = HashSet::new();
    let mut fetching = HashSet::new();
    for (device, parcel) in listing.iter().filter_map(|(rel, f)| parcel_at(rel, f)) {
        there.insert(parcel.fingerprint.clone());
        if device == own {
            if !wanted_elsewhere.contains(&parcel.fingerprint) {
                plan.clear.push(parcel.file);
            }
        } else if wanted.contains(&parcel.fingerprint)
            && parcel.file.size <= MAX_BOOK_BYTES
            // Two devices may have sent it: one is enough.
            && fetching.insert(parcel.fingerprint.clone())
        {
            plan.fetch.push(parcel);
        }
    }
    plan.send = wanted_elsewhere
        .iter()
        .filter(|fp| !there.contains(*fp) && has(fp))
        .cloned()
        .collect();
    plan.send.sort();
    plan
}

/// Puts a book in the cloud for the device that asked for it.
pub fn send(
    own: &str,
    fp: &str,
    path: &Path,
    format: BookFormat,
    remote: &mut dyn Remote,
) -> Result<()> {
    if fs::metadata(path)?.len() > MAX_BOOK_BYTES {
        return Err(Error::invalid("The file is too large to send."));
    }
    // The file may have been replaced since the last scan; the other device would turn it down.
    if fingerprint::fingerprint(path)? != fp {
        return Err(Error::invalid("The file has changed."));
    }
    let rel = format!("{own}/{PARCELS_DIR}/{fp}.{}", format.as_str());
    remote.put_file(&rel, path)
}

/// Downloads a parcel by way of `downloads` and adds it to the library as `name`, unless it
/// isn't wanted any more by the time it's here. Returns whether it was added.
pub fn fetch(
    library: &Library,
    parcel: &Parcel,
    name: &str,
    downloads: &Path,
    remote: &mut dyn Remote,
) -> Result<bool> {
    let fp = &parcel.fingerprint;
    let dir = downloads.join(fp);
    fs::create_dir_all(&dir)?;
    let file = dir.join(format!("{name}.{}", parcel.format.as_str()));
    let added = remote.fetch(&parcel.file, &file).and_then(|()| {
        if fingerprint::fingerprint(&file)? != *fp {
            return Err(Error::Network("The copy arrived damaged.".into()));
        }
        if !library.store.wanted().contains_key(fp) {
            return Ok(false);
        }
        library.add_books(std::slice::from_ref(&file))?;
        Ok(true)
    });
    let _ = fs::remove_dir_all(&dir);
    if added? {
        library.store.change_wanted(|books| {
            books.remove(fp);
        })?;
        return Ok(true);
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::super::mirror::MirrorState;
    use super::super::mirror::tests::{Cloud, sync};
    use super::*;
    use crate::store::Wanted;

    const LAPTOP: &str = "aaaaaaaaaaaaaaaa";
    const PHONE: &str = "bbbbbbbbbbbbbbbb";
    const TABLET: &str = "cccccccccccccccc";

    struct Device {
        dir: tempfile::TempDir,
        id: &'static str,
        library: Library,
        mirror: MirrorState,
    }

    impl Device {
        fn new(id: &'static str) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let library = Library::open(dir.path(), id, id).unwrap();
            Self {
                dir,
                id,
                library,
                mirror: MirrorState::default(),
            }
        }

        fn add(&self, name: &str, bytes: &[u8]) -> String {
            let path = self.dir.path().join(name);
            fs::write(&path, bytes).unwrap();
            fingerprint::fingerprint(&path).unwrap()
        }

        fn want(&self, fp: &str, name: &str) {
            let wanted = Wanted {
                asked_at: crate::fsutil::now_ms(),
                name: name.into(),
            };
            self.library
                .store
                .change_wanted(|books| {
                    books.insert(fp.into(), wanted);
                })
                .unwrap();
        }

        /// The file holding a book, if this device has it.
        fn file(&self, fp: &str) -> Option<std::path::PathBuf> {
            fs::read_dir(self.dir.path())
                .unwrap()
                .map(|e| e.unwrap().path())
                .filter(|p| BookFormat::from_path(p).is_some())
                .find(|p| fingerprint::fingerprint(p).unwrap() == fp)
        }

        /// What a full pass does: the reading data, then the parcels.
        fn pass(&mut self, cloud: &mut Cloud) -> Plan {
            let store = &self.library.store;
            sync(store.devices_dir(), self.id, &mut self.mirror, cloud).unwrap();
            let listing = cloud.listing().unwrap();
            let wanted = store.wanted();
            let plan = plan(
                self.id,
                &listing,
                &wanted.keys().cloned().collect(),
                &store.wanted_elsewhere(),
                |fp| self.file(fp).is_some(),
            );
            for file in &plan.clear {
                cloud.remove(file).unwrap();
            }
            for parcel in &plan.fetch {
                let name = &wanted[&parcel.fingerprint].name;
                let downloads = tempfile::tempdir().unwrap();
                assert!(fetch(&self.library, parcel, name, downloads.path(), cloud).unwrap());
                assert_eq!(fs::read_dir(downloads.path()).unwrap().count(), 0);
            }
            for fp in &plan.send {
                let path = self.file(fp).unwrap();
                let format = BookFormat::from_path(&path).unwrap();
                send(self.id, fp, &path, format, cloud).unwrap();
            }
            plan
        }
    }

    fn parcels(cloud: &Cloud) -> Vec<&String> {
        cloud
            .files
            .keys()
            .filter(|rel| rel.contains(PARCELS_DIR))
            .collect()
    }

    #[test]
    fn a_book_travels_to_the_device_that_asked() {
        let mut cloud = Cloud::default();
        let (mut laptop, mut phone) = (Device::new(LAPTOP), Device::new(PHONE));
        let mut tablet = Device::new(TABLET);
        let dune = phone.add("dune-v2.epub", b"the spice");
        phone.add("Emma.epub", b"handsome, clever, and rich");

        laptop.want(&dune, "Frank Herbert - Dune");
        assert!(laptop.pass(&mut cloud).is_empty(), "nobody has sent it yet");
        assert_eq!(phone.pass(&mut cloud).send, [dune.as_str()]);
        assert_eq!(parcels(&cloud), [&format!("{PHONE}/parcels/{dune}.epub")]);
        assert!(phone.pass(&mut cloud).is_empty(), "it's sent only once");
        assert!(tablet.pass(&mut cloud).is_empty(), "it didn't ask");

        assert_eq!(laptop.pass(&mut cloud).fetch.len(), 1);
        let arrived = laptop.dir.path().join("Frank Herbert - Dune.epub");
        assert_eq!(fs::read(arrived).unwrap(), b"the spice");
        assert!(laptop.library.store.wanted().is_empty());

        // The phone hears it arrived and clears up; then there's nothing more to do.
        laptop.pass(&mut cloud);
        assert_eq!(phone.pass(&mut cloud).clear.len(), 1);
        assert!(parcels(&cloud).is_empty());
        assert!(phone.pass(&mut cloud).is_empty());
        assert!(laptop.pass(&mut cloud).is_empty());
        assert!(tablet.file(&dune).is_none());
        let in_store = phone.library.store.devices_dir().join(PHONE);
        assert!(!in_store.join(PARCELS_DIR).exists(), "only in the cloud");
    }

    #[test]
    fn a_request_can_be_taken_back() {
        let mut cloud = Cloud::default();
        let (mut laptop, mut phone) = (Device::new(LAPTOP), Device::new(PHONE));
        let dune = phone.add("Dune.epub", b"the spice");
        laptop.want(&dune, "Dune");
        laptop.pass(&mut cloud);
        phone.pass(&mut cloud);

        let store = &laptop.library.store;
        store.change_wanted(|books| books.clear()).unwrap();
        assert!(laptop.pass(&mut cloud).is_empty());
        assert_eq!(phone.pass(&mut cloud).clear.len(), 1);
        assert!(laptop.file(&dune).is_none());
    }

    #[test]
    fn a_damaged_or_changed_book_isnt_added() {
        let mut cloud = Cloud::default();
        let (mut laptop, phone) = (Device::new(LAPTOP), Device::new(PHONE));
        let dune = phone.add("Dune.epub", b"the spice");
        laptop.want(&dune, "Dune");
        // The phone's file was replaced after it was indexed.
        phone.add("Dune.epub", b"another edition");
        let path = phone.dir.path().join("Dune.epub");
        assert!(send(PHONE, &dune, &path, BookFormat::Epub, &mut cloud).is_err());
        assert!(parcels(&cloud).is_empty());

        let rel = format!("{PHONE}/{PARCELS_DIR}/{dune}.epub");
        let file = cloud.put(&rel, b"the sp").unwrap();
        let parcel = parcel_at(&rel, &file).unwrap().1;
        let downloads = tempfile::tempdir().unwrap();
        let library = &laptop.library;
        assert!(fetch(library, &parcel, "Dune", downloads.path(), &mut cloud).is_err());
        assert!(laptop.library.store.wanted().contains_key(&dune));
        assert_eq!(fs::read_dir(downloads.path()).unwrap().count(), 0);
        assert!(!laptop.dir.path().join("Dune.epub").exists());

        // Taken back while it was downloading.
        let store = &laptop.library.store;
        store.change_wanted(|books| books.clear()).unwrap();
        cloud.put(&rel, b"the spice").unwrap();
        assert!(
            !fetch(
                &laptop.library,
                &parcel,
                "Dune",
                downloads.path(),
                &mut cloud
            )
            .unwrap()
        );
        assert!(laptop.pass(&mut cloud).fetch.is_empty());
    }

    #[test]
    fn old_requests_are_forgotten() {
        let laptop = Device::new(LAPTOP);
        let dune = "0123456789abcdef0123456789abcdef";
        let store = &laptop.library.store;
        store
            .change_wanted(|books| {
                let asked_at = crate::fsutil::now_ms() - 31 * 24 * 60 * 60 * 1000;
                let name = "Dune".into();
                books.insert(dune.into(), Wanted { asked_at, name });
            })
            .unwrap();
        assert!(store.wanted().is_empty());
    }

    #[test]
    fn only_parcels_are_parcels() {
        let file = RemoteFile {
            id: 1,
            size: 1,
            rev: "1".into(),
        };
        let fp = "0123456789abcdef0123456789abcdef";
        assert!(parcel_at(&format!("{PHONE}/parcels/{fp}.pdf"), &file).is_some());
        for rel in [
            format!("{PHONE}/parcels/{fp}.sh"),
            format!("{PHONE}/parcels/../{fp}.pdf"),
            format!("{PHONE}/parcels/x.pdf"),
            format!("{PHONE}/books/{fp}.json"),
            format!("nope/parcels/{fp}.pdf"),
        ] {
            assert!(parcel_at(&rel, &file).is_none(), "{rel}");
        }
    }
}
