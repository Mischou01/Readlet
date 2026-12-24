//! Reading a dictionary file. tools/dictionaries/build.ts writes them and describes the format;
//! `fold` here must match the one there.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};

const MAGIC: &[u8; 8] = b"RLDICT1\n";
/// More than any header or unpacked block needs: a damaged file mustn't fill the memory.
const MAX_BYTES: u64 = 16 * 1024 * 1024;

enum Source {
    BuiltIn(&'static [u8]),
    File(Mutex<File>),
}

impl Source {
    fn read(&self, offset: u64, length: u64) -> Result<Vec<u8>> {
        if length > MAX_BYTES {
            return Err(damaged());
        }
        match self {
            Self::BuiltIn(bytes) => usize::try_from(offset)
                .ok()
                .and_then(|start| bytes.get(start..start + length as usize))
                .map(<[u8]>::to_vec)
                .ok_or_else(damaged),
            Self::File(file) => {
                let mut file = file.lock().unwrap_or_else(|e| e.into_inner());
                file.seek(SeekFrom::Start(offset))?;
                let mut bytes = vec![0; length as usize];
                file.read_exact(&mut bytes)?;
                Ok(bytes)
            }
        }
    }
}

fn damaged() -> Error {
    Error::invalid("The dictionary file is damaged. Remove it in Settings and download it again")
}

#[derive(Deserialize)]
struct Header {
    version: String,
    /// Each block's first key and packed size, in the file's order.
    blocks: Vec<(String, u64)>,
}

#[derive(Deserialize)]
struct Row {
    k: String,
    #[serde(default)]
    e: Vec<RowEntry>,
    /// Words this is a form of: as written, the word with the entry, and which of its parts of
    /// speech ("went" is only "go" as a verb).
    #[serde(default)]
    f: Vec<(String, String, Vec<String>)>,
}

#[derive(Deserialize)]
struct RowEntry {
    w: String,
    p: String,
    d: Vec<String>,
}

/// What a word means, as one part of speech.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// The word the entry is for: "run" when "ran" was looked up.
    pub word: String,
    pub part_of_speech: String,
    pub definitions: Vec<String>,
}

/// The key a word is filed under: case, ß/ss and apostrophe style don't matter.
pub fn fold(word: &str) -> String {
    word.to_lowercase()
        .replace('ß', "ss")
        .replace('’', "'")
        .replace('\u{ad}', "")
        .trim()
        .to_owned()
}

/// An open dictionary. Only the list of blocks stays in memory.
pub struct DictionaryFile {
    source: Source,
    pub version: String,
    /// First key, offset and packed size.
    blocks: Vec<(String, u64, u64)>,
}

impl DictionaryFile {
    pub fn built_in(bytes: &'static [u8]) -> Result<Self> {
        Self::new(Source::BuiltIn(bytes))
    }

    pub fn open(path: &Path) -> Result<Self> {
        Self::new(Source::File(Mutex::new(File::open(path)?)))
    }

    fn new(source: Source) -> Result<Self> {
        let start = source.read(0, 12)?;
        let (magic, length) = start.split_at(MAGIC.len());
        if magic != MAGIC {
            return Err(damaged());
        }
        let length = u64::from(u32::from_le_bytes(
            length.try_into().map_err(|_| damaged())?,
        ));
        let header: Header = serde_json::from_slice(&source.read(12, length)?)?;
        let mut offset = 12 + length;
        let blocks = header
            .blocks
            .into_iter()
            .map(|(key, size)| {
                let block = (key, offset, size);
                offset += size;
                block
            })
            .collect();
        Ok(Self {
            source,
            version: header.version,
            blocks,
        })
    }

    fn row(&self, key: &str) -> Result<Option<Row>> {
        let after = self
            .blocks
            .partition_point(|(first, ..)| first.as_str() <= key);
        let Some((_, offset, size)) = after.checked_sub(1).and_then(|i| self.blocks.get(i)) else {
            return Ok(None);
        };
        let packed = self.source.read(*offset, *size)?;
        let mut text = Vec::new();
        brotli_decompressor::Decompressor::new(packed.as_slice(), 4096)
            .take(MAX_BYTES)
            .read_to_end(&mut text)?;
        let rows: Vec<Row> = serde_json::from_slice(&text)?;
        Ok(rows.into_iter().find(|row| row.k == key))
    }

    /// What `word` means, most likely meaning first. A form leads to its word: "ran" to "run".
    pub fn look_up(&self, word: &str) -> Result<Vec<Entry>> {
        let word = word.trim();
        let Some(row) = self.row(&fold(word))? else {
            return Ok(Vec::new());
        };
        // Words written just like this come first: "essen" isn't "Essen", nor "Maße" "Masse".
        let other = |written: &str| written != word;
        let mut found: Vec<(bool, Entry)> = Vec::new();
        for (form, of, parts) in &row.f {
            let Some(base) = self.row(&fold(of))? else {
                continue;
            };
            for e in base.e {
                if e.w == *of && parts.contains(&e.p) {
                    found.push((other(form), e.into()));
                }
            }
        }
        for e in row.e {
            found.push((other(&e.w), e.into()));
        }
        // Then the word with the most meanings, all its parts of speech together: "does" is far
        // more often "do" than several does.
        let weight = |word: &str| -> usize {
            found
                .iter()
                .filter(|(_, e)| e.word == word)
                .map(|(_, e)| e.definitions.len())
                .sum()
        };
        let mut order: Vec<(bool, usize, usize)> = found
            .iter()
            .enumerate()
            .map(|(i, (other, e))| (*other, usize::MAX - weight(&e.word), i))
            .collect();
        order.sort();
        let mut entries: Vec<Entry> = Vec::new();
        for (_, _, i) in order {
            let entry = &found[i].1;
            if !entries.contains(entry) {
                entries.push(entry.clone());
            }
        }
        Ok(entries)
    }
}

impl From<RowEntry> for Entry {
    fn from(e: RowEntry) -> Self {
        Self {
            word: e.w,
            part_of_speech: e.p,
            definitions: e.d,
        }
    }
}
