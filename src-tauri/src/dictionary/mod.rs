//! Looking words up without the internet: a small English dictionary that comes with the app,
//! and larger ones the reader can download. docs/DICTIONARIES.md has where they come from.

mod file;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use serde::Serialize;

use crate::error::{Error, Result};
use crate::net;
use file::DictionaryFile;
pub use file::Entry;

/// Open English WordNet 2026 (CC BY 4.0).
static BUILT_IN: &[u8] = include_bytes!("../../dictionaries/en-wordnet.rldict");
const BUILT_IN_ID: &str = "en-wordnet";

/// Where the downloads are. Readlet only takes a file that matches the hash below, so replacing
/// one there also means a new version of the app.
const DOWNLOADS: &str =
    "https://github.com/Mischou01/Readlet/releases/download/dictionaries-2026-12";

struct Download {
    id: &'static str,
    language: &'static str,
    name: &'static str,
    version: &'static str,
    bytes: u64,
    blake3: &'static str,
}

const AVAILABLE: &[Download] = &[
    Download {
        id: "en-wiktionary",
        language: "en",
        name: "Wiktionary",
        version: "2026-12",
        bytes: 33_510_278,
        blake3: "459e4db61bd4f6afe069017a93912bcc3d26517cdde3c3268801909724d6af9c",
    },
    Download {
        id: "de-wiktionary",
        language: "de",
        name: "Wiktionary",
        version: "2026-12",
        bytes: 12_498_039,
        blake3: "ec1c7cc3d3c97aac2e8d60ffbe6ebb5803e816c3d7ec139a18387bd4e51512ea",
    },
];

/// A dictionary the reader has or can get.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictionaryInfo {
    pub id: &'static str,
    pub language: &'static str,
    pub name: &'static str,
    /// What downloading it takes.
    pub bytes: u64,
    pub installed: bool,
    /// Installed, but this version of Readlet has a newer one.
    pub outdated: bool,
}

/// What looking a word up found.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LookedUp {
    pub entries: Vec<Entry>,
    /// The language of the dictionary they're from, which may not be the book's.
    pub language: Option<&'static str>,
    /// A dictionary for the book's language that could be downloaded.
    pub download: Option<DictionaryInfo>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

pub struct Dictionaries {
    dir: PathBuf,
    open: Mutex<HashMap<&'static str, Arc<DictionaryFile>>>,
    downloading: Mutex<HashSet<&'static str>>,
}

impl Dictionaries {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            open: Mutex::default(),
            downloading: Mutex::default(),
        }
    }

    fn path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.rldict"))
    }

    /// The dictionary, if it's there and readable.
    fn get(&self, id: &'static str) -> Option<Arc<DictionaryFile>> {
        let mut open = lock(&self.open);
        if let Some(dictionary) = open.get(id) {
            return Some(dictionary.clone());
        }
        let opened = if id == BUILT_IN_ID {
            DictionaryFile::built_in(BUILT_IN)
        } else {
            let path = self.path(id);
            if !path.exists() {
                return None;
            }
            DictionaryFile::open(&path)
        };
        match opened {
            Ok(dictionary) => {
                let dictionary = Arc::new(dictionary);
                open.insert(id, dictionary.clone());
                Some(dictionary)
            }
            Err(e) => {
                log::warn!("can't read the dictionary {id}: {e}");
                None
            }
        }
    }

    fn info(&self, download: &Download) -> DictionaryInfo {
        let installed = self.get(download.id);
        DictionaryInfo {
            id: download.id,
            language: download.language,
            name: download.name,
            bytes: download.bytes,
            outdated: installed
                .as_ref()
                .is_some_and(|d| d.version != download.version),
            installed: installed.is_some(),
        }
    }

    pub fn list(&self) -> Vec<DictionaryInfo> {
        AVAILABLE.iter().map(|d| self.info(d)).collect()
    }

    /// Looks `word` up for a book in `language`: in that language's dictionaries, then in the
    /// others, for a foreign word in the text. If there's no dictionary for the book's language,
    /// nothing is looked up, because "Gift" and "fast" are words in German and English that mean
    /// different things.
    pub fn look_up(&self, word: &str, language: Option<&str>) -> Result<LookedUp> {
        // A book that doesn't say is most likely English, or whatever the reader has.
        let language = language
            .and_then(|l| l.split(['-', '_']).next())
            .map(str::to_lowercase)
            .filter(|l| !l.is_empty() && l != "und");
        let code = match language.as_deref() {
            Some("eng") | None => "en",
            Some("deu" | "ger") => "de",
            Some(other) => other,
        };
        let mut result = LookedUp {
            download: AVAILABLE
                .iter()
                .find(|d| d.language == code)
                .map(|d| self.info(d))
                .filter(|d| !d.installed),
            ..LookedUp::default()
        };
        const ALL: [(&str, &str); 3] = [
            ("en", "en-wiktionary"),
            ("en", BUILT_IN_ID),
            ("de", "de-wiktionary"),
        ];
        let (own, others): (Vec<_>, Vec<_>) = ALL
            .iter()
            .filter_map(|(lang, id)| self.get(id).map(|d| (*lang, d)))
            .partition(|(lang, _)| *lang == code);
        if own.is_empty() {
            return Ok(result);
        }
        for (lang, dictionary) in own.into_iter().chain(others) {
            let entries = dictionary.look_up(word)?;
            if !entries.is_empty() {
                result.entries = entries;
                result.language = Some(lang);
                break;
            }
        }
        Ok(result)
    }

    /// Downloads a dictionary, or a newer version of one. `progress` gets the bytes so far.
    pub fn download(&self, id: &str, progress: impl FnMut(u64)) -> Result<()> {
        let download = AVAILABLE
            .iter()
            .find(|d| d.id == id)
            .ok_or_else(|| Error::invalid("There's no such dictionary"))?;
        if !lock(&self.downloading).insert(download.id) {
            return Err(Error::invalid("This dictionary is already downloading"));
        }
        let done = self.fetch(download, progress);
        lock(&self.downloading).remove(download.id);
        done
    }

    fn fetch(&self, download: &Download, progress: impl FnMut(u64)) -> Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        let part = self.dir.join(format!("{}.part", download.id));
        let url = format!("{DOWNLOADS}/{}.rldict", download.id);
        // The limit is one the whole file must stay under.
        net::download_with_progress(&url, download.bytes + 1, &part, progress)?;
        let kept = self.install(download.id, download.blake3, &part);
        if kept.is_err() {
            let _ = std::fs::remove_file(&part);
        }
        kept
    }

    fn install(&self, id: &'static str, hash: &str, part: &std::path::Path) -> Result<()> {
        let mut hasher = blake3::Hasher::new();
        hasher.update_reader(std::fs::File::open(part)?)?;
        if hasher.finalize().to_hex().as_str() != hash {
            return Err(Error::Network(
                "The dictionary didn't arrive in one piece. Try again".into(),
            ));
        }
        DictionaryFile::open(part)?;
        let mut open = lock(&self.open);
        open.remove(id);
        std::fs::rename(part, self.path(id))?;
        Ok(())
    }

    pub fn remove(&self, id: &str) -> Result<()> {
        let download = AVAILABLE
            .iter()
            .find(|d| d.id == id)
            .ok_or_else(|| Error::invalid("There's no such dictionary"))?;
        let mut open = lock(&self.open);
        open.remove(download.id);
        match std::fs::remove_file(self.path(download.id)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dictionaries() -> (tempfile::TempDir, Dictionaries) {
        let dir = tempfile::tempdir().unwrap();
        let dictionaries = Dictionaries::new(dir.path().to_owned());
        (dir, dictionaries)
    }

    /// Puts the built-in dictionary where a downloaded one goes.
    fn install(dictionaries: &Dictionaries, id: &'static str) {
        let part = dictionaries.dir.join("part");
        std::fs::write(&part, BUILT_IN).unwrap();
        let hash = blake3::hash(BUILT_IN).to_hex();
        dictionaries.install(id, &hash, &part).unwrap();
    }

    fn first(dictionaries: &Dictionaries, word: &str) -> (String, String) {
        let found = dictionaries.look_up(word, Some("en")).unwrap();
        let entry = found.entries.first().expect(word);
        (entry.word.clone(), entry.part_of_speech.clone())
    }

    #[test]
    fn english_works_without_downloading_anything() {
        let (_dir, d) = dictionaries();
        for (word, base, part) in [
            ("dune", "dune", "Noun"),
            ("Dunes", "dune", "Noun"),
            // Irregular forms, and only as the part of speech they're a form of.
            ("went", "go", "Verb"),
            ("mice", "mouse", "Noun"),
            ("stopped", "stop", "Verb"),
            ("flies", "fly", "Verb"),
            ("happier", "happy", "Adjective"),
            // More often "do" than a deer.
            ("does", "do", "Verb"),
        ] {
            assert_eq!(first(&d, word), (base.into(), part.into()), "{word}");
        }
        assert!(d.look_up("qwzx", Some("en")).unwrap().entries.is_empty());
        assert!(d.look_up("", Some("en")).unwrap().entries.is_empty());
        // Before the first key and after the last.
        assert!(d.look_up("\u{1}", None).unwrap().entries.is_empty());
        assert!(d.look_up("\u{10ffff}", None).unwrap().entries.is_empty());
    }

    #[test]
    fn a_book_in_another_language_gets_no_english_meanings() {
        let (_dir, d) = dictionaries();
        let found = d.look_up("Gift", Some("de-AT")).unwrap();
        assert!(found.entries.is_empty());
        assert_eq!(found.download.unwrap().id, "de-wiktionary");
        let found = d.look_up("pain", Some("fr")).unwrap();
        assert!(found.entries.is_empty() && found.download.is_none());

        // With its own dictionary, a word that isn't in it may be a foreign one.
        install(&d, "de-wiktionary");
        let found = d.look_up("Gift", Some("de-AT")).unwrap();
        assert_eq!((found.language, found.download), (Some("de"), None));
        assert!(!found.entries.is_empty());
    }

    #[test]
    fn dictionaries_are_installed_and_removed() {
        let (dir, d) = dictionaries();
        assert!(d.list().iter().all(|i| !i.installed && !i.outdated));
        install(&d, "en-wiktionary");
        let info = &d.list()[0];
        // The test file has another version than the download.
        assert!(info.installed && info.outdated);
        d.remove("en-wiktionary").unwrap();
        d.remove("en-wiktionary").unwrap();
        assert!(!d.list()[0].installed);
        assert!(d.remove("../settings").is_err());

        let part = dir.path().join("part");
        std::fs::write(&part, "not a dictionary").unwrap();
        assert!(d.install("en-wiktionary", "wrong", &part).is_err());
        let hash = blake3::hash(b"not a dictionary").to_hex();
        assert!(d.install("en-wiktionary", &hash, &part).is_err());
        assert!(!d.list()[0].installed);
    }

    #[test]
    fn the_downloads_are_filled_in() {
        for d in AVAILABLE {
            assert!(d.bytes > 1_000_000 && d.blake3.len() == 64, "{}", d.id);
        }
    }
}
