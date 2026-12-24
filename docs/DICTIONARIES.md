# Dictionaries

Define looks a word up on the device first (`src-tauri/src/dictionary`), and on Wiktionary's site
only if it isn't there and the reader has agreed to that.

| Dictionary                                     | Size    | How it gets there   | License      |
| ---------------------------------------------- | ------- | ------------------- | ------------ |
| Open English WordNet 2026                      | 5.0 MB  | built into the app  | CC BY 4.0    |
| English, from the English Wiktionary (2026-12) | 33.5 MB | downloaded on a tap | CC BY-SA 4.0 |
| German, from the German Wiktionary (2026-12)   | 12.5 MB | downloaded on a tap | CC BY-SA 4.0 |

WordNet has no function words ("the", "with"), and few names. A word is looked up in the book's
language, then in the other dictionaries, in case it's a foreign word. Without a dictionary for the
book's language nothing is looked up: "Gift" means something else in German.

## Why not ready-made files

There are StarDict files made from Wiktionary (the ones KOReader offers). Checked on 2026-12-24,
the German one had no entry for _laufen_, _gehen_, _kommen_, _nach_ or _vor_, and the files are
three to four times the size, because they also have etymologies, pronunciation and markup.
Readlet's own files have only what a reader needs, and every inflected form leads to its word
(_lief_ to _laufen_, _went_ to _go_ as a verb).

How many of the different words in a book are found, on a sample of every tenth:

| Book                            | Dictionary         | Found |
| ------------------------------- | ------------------ | ----- |
| Pride and Prejudice             | built-in English   | 93%   |
| Pride and Prejudice             | downloaded English | 97%   |
| Die Verwandlung                 | German             | 96%   |
| Also sprach Zarathustra (1880s) | German             | 88%   |

What's missing is mostly names, compounds and, in Zarathustra, spellings from before 1901.

## Making the files

The sources are the WordNet JSON release from <https://en-word.net/downloads>, and the extracts by
wiktextract from <https://kaikki.org>: `de-extract.jsonl.gz` (300 MB) for German, the "English"
word list (3.4 GB) for English.

```
bun tools/dictionaries/build.ts wordnet <folder>/src/yaml 2026 src-tauri/dictionaries/en-wordnet.rldict
bun tools/dictionaries/build.ts wiktionary de de-extract.jsonl.gz 2026-12 de-wiktionary.rldict
bun tools/dictionaries/build.ts wiktionary en kaikki.org-dictionary-English.jsonl 2026-12 en-wiktionary.rldict
```

The two downloads are files of a GitHub release of this repository, named `dictionaries-` and the
version. The app only takes files with the size and BLAKE3 hash in
`src-tauri/src/dictionary/mod.rs`, so a new version needs a new release, and those and the address
changed there. Older versions of the app keep using the release they know: don't delete it.
