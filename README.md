# Readlet

E-reader for Linux and Android. Built with Tauri 2, React and
[foliate-js](https://github.com/johnfactotum/foliate-js).

![Library](docs/screenshots/library.webp)

## Features

- Library with search, sorting, series, shelves, reading status and book details
- Reading history, rereads included, and suggestions of what to read next
- Refresh by pulling down on a phone, or with R or Ctrl+R
- Editable book details and covers, with lookup on Open Library
- Formats: EPUB, MOBI, AZW3, FB2, CBZ and PDF (experimental); no DRM support
- Paginated or scrolled reader, two-page spreads, table of contents, in-book search, four themes,
  adjustable fonts and spacing
- Highlights in five colours, notes, bookmarks, Markdown export
- Definitions without the internet: English comes with the app, fuller English and German
  dictionaries can be downloaded; with links to Wiktionary and Wikipedia
- Reading stats: time, streaks, speed and goals
- Sync of reading data through kDrive: your place, highlights, notes and stats on every device,
  and the books you read elsewhere shown even where their file isn't, with a button to get them
- Read-aloud via Speech Dispatcher (Linux) or the system TTS engine (Android), at any speed
  from 0.5× to 2×, with a sleep timer
- PDF and comic zoom with a view lock, and dark PDF pages in the dark themes
- Highlights and notes carry over to a new edition of a book
- Android: keep-awake while reading, volume keys for page turns, lock-screen playback controls,
  home-screen widgets (continue reading, the reading goal and streak, the books being read)

|                                                 |                                                 |
| ----------------------------------------------- | ----------------------------------------------- |
| ![Reader](docs/screenshots/reader.webp)         | ![Read-aloud](docs/screenshots/read-aloud.webp) |
| ![Highlights](docs/screenshots/highlights.webp) | ![Stats](docs/screenshots/stats.webp)           |

## Data

Readlet reads books from a folder and stores progress, highlights and stats in `.readlet/` inside
it. Each device writes only to its own subdirectory and all of them are merged on read, so the
folder can be synced with Syncthing, Nextcloud or similar without conflicts. Alternatively,
Readlet syncs `.readlet/` itself through a folder in kDrive (Settings › Sync), with a personal API
token kept in the system keyring (the Android keystore on a phone). Book files are only sent when
you press “Get this book” on another device: the file goes through your kDrive and is moved to its
trash once it has arrived. Book files are never modified: edited details and chosen covers are
stored in `.readlet/` too. Books are identified by a content fingerprint, so renaming or moving a
file keeps its data. The SQLite index in the app data directory is a cache and can be rebuilt from the folder.

Readlet only goes online when asked: Wiktionary for words its own dictionaries don't have (once
enabled in Settings), GitHub for downloading a dictionary, Open Library when you search for a book's
details, and kDrive once you connect it for sync.

## Install

Download the `.deb`, `.rpm`, AppImage or Android APK from the
[latest release](https://github.com/Mischou01/Readlet/releases/latest). The `main-build`
pre-release has the newest build from `main`; it's signed with the same key, so either APK
installs over the other.

**Linux:** read-aloud needs Speech Dispatcher and a voice (`sudo dnf install speech-dispatcher
espeak-ng` on Fedora). The AppImage does not install them.

**Android:** requires Android 11 or newer. The app asks for _All files access_ to read the books
folder. Read-aloud uses the text-to-speech engine set in the system settings. The library is
rescanned when the app returns to the foreground.

## Development

Requires Rust 1.88+, [bun](https://bun.sh) and
[Tauri's system libraries](https://v2.tauri.app/start/prerequisites/). On Fedora:

```sh
sudo dnf install webkit2gtk4.1-devel openssl-devel curl wget file libappindicator-gtk3-devel \
  librsvg2-devel libxdo-devel
sudo dnf group install c-development
```

```sh
git clone --recurse-submodules https://github.com/Mischou01/Readlet
cd Readlet
bun install
bun tauri dev                                    # run with hot reload
bun run check                                    # types, lint, formatting, UI tests
cargo test --manifest-path src-tauri/Cargo.toml
bun tauri build                                  # release build and packages
```

For Android, install the SDK, NDK and JDK 17+ and set `ANDROID_HOME` and `NDK_HOME`:

```sh
rustup target add aarch64-linux-android
bun tauri android dev
bun tauri android build --apk --target aarch64
```

See [docs/PLAN.md](docs/PLAN.md) for the architecture and [docs/SIGNING.md](docs/SIGNING.md) for
signing release APKs.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE). Third-party licenses: foliate-js (MIT), pdf.js
(Apache-2.0), Figtree, Literata, Newsreader and Atkinson Hyperlegible Next (SIL OFL), Lucide
(ISC).
