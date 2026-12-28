<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/hero-dark.webp">
  <img src="docs/screenshots/hero-light.webp" alt="Readlet: a calm place to read the books you already have, for Linux and Android. The same library, open at The Wind in the Willows, on a computer and on a phone.">
</picture>

<p align="center">
  <a href="https://github.com/Mischou01/Readlet/releases/latest"><b>Download for Linux or Android</b></a>
  &nbsp;·&nbsp; <a href="#install">Install</a>
  &nbsp;·&nbsp; <a href="#your-books-stay-yours">Your data</a>
  &nbsp;·&nbsp; <a href="#build-it-yourself">Build it</a>
</p>

Point Readlet at a folder of e-books and start reading. There's no account and no shop, and nothing
to import. The phone app isn't a companion to the desktop one: it's the same Readlet, laid out for
your thumb.

## One day, one book

<img align="right" width="28%" src="docs/screenshots/tram.webp" alt="Readlet on a phone: the word “sculls” is selected in the text, with its definitions on a card below.">

### 8:10, on the tram

No signal, and the Water Rat has just taken to the _sculls_. Hold the word and there it is: an
English dictionary comes with the app, and a fuller one can be downloaded, as can a German one.

- Turn pages with a tap or a swipe, or the **volume keys** if you switch that on
- The screen stays on while you read
- **Home-screen widgets** for your book, today's goal and everything you're in the middle of

<br clear="all">

### 12:30, at your desk

The laptop opens the book where the phone left it, once [sync](#your-books-stay-yours) is set up.
Highlight the good bits in five colours, add a note, and find them all again on the Highlights page,
or export them as Markdown.

<img src="docs/screenshots/desk.webp" alt="Readlet on Linux: a passage highlighted in yellow, with the note “Favourite line so far”.">

<img align="left" width="28%" src="docs/screenshots/kitchen.webp" alt="Read-aloud on a phone: the sentence being spoken is marked in the text, above the playback controls.">

### 19:00, doing the dishes

Your hands are wet, so Readlet reads to you. It marks each sentence as it goes and turns the pages.

Pick any speed from 0.5× to 2×, pause from the **lock screen** or your headphones, and choose among
the voices your system already has.

<br clear="all">

<img align="right" width="28%" src="docs/screenshots/night.webp" alt="The Night theme on a phone, with the sleep timer set to 30 minutes.">

### 23:10, lights out

Switch to Night, a nearly black page, and let it read you to sleep. The timer runs from 5 minutes
to 2 hours, or to the end of the chapter.

- Four themes: Paper, Sepia, Dusk and Night, or Auto for light and dark
- Literata, Newsreader, Atkinson Hyperlegible Next or the book's own font

<br clear="all">

### And at the end of the year

Every day is a pebble, bigger the longer you read. Pick a book to light up the days you spent
with it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/year-dark.webp">
  <img src="docs/screenshots/year-light.webp" alt="The Stats page: hours read, books finished against the year's goal, a 23-day streak, and a calendar with a pebble for each day.">
</picture>

## Every book has its own light

Readlet has no accent colour. It takes one from the cover of the book you're reading, softens it,
and lets it colour everything else.

<img src="docs/screenshots/auras.webp" alt="Four libraries side by side: blue with Sherlock Holmes, red with Jane Eyre, green with The Secret Garden and gold with The Three Musketeers.">

<details>
<summary><b>Everything else it does</b></summary>

<br>

**Formats:** EPUB, MOBI, AZW3, FB2, CBZ and PDF (experimental). Books with DRM can't be opened.

**Library**

- Search, sorting, series, shelves and reading status
- Free books from Project Gutenberg, added straight to your folder
- Book details and covers you can edit, with lookup on Open Library
- Reading history, rereads included, and suggestions of what to read next

**Reading**

- Pages or scrolling, and two pages side by side on a wide screen
- Contents, search, bookmarks, footnotes in place, and the time left in the chapter
- A preview of the text as you drag through the book
- Zoom with a view lock for PDFs and comics, and dark PDF pages in the dark themes
- Highlights and notes that carry over to a new edition of a book

**Stats:** time, pace, a daily and a yearly goal, and a streak that takes 15 minutes a day to keep.

</details>

## Your books stay yours

```text
Books/
├── The Wind in the Willows.epub      never modified
├── Jane Eyre.epub
└── .readlet/devices/
    ├── laptop/                       written only by the laptop
    └── phone/                        written only by the phone
```

Your place, highlights and stats live beside your books, in plain files. Each device writes only to
its own folder and reads everyone's, so two devices never edit the same file. Rename or move a book
and its data still finds it.

**To sync,** share the folder with Syncthing, Nextcloud or similar. Or connect
[kDrive](https://www.infomaniak.com/en/ksuite/kdrive) in Settings with an API token: that syncs your reading data, and
sends a book only when you press “Get this book” on another device.

**Readlet only goes online when you ask it to:** for a book from Project Gutenberg, a book's details
from Open Library, a dictionary download from GitHub, words its dictionaries don't have from
Wiktionary (off until you allow it), and kDrive once it's connected.

## Install

Everything is on the [releases page](https://github.com/Mischou01/Readlet/releases/latest).

|             | Get                          | Good to know                                                                                                                                    |
| ----------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Android** | `.apk`                       | Android 11 or newer, on a 64-bit ARM phone. It asks for _All files access_, to read your books folder                                           |
| **Linux**   | `.rpm`, `.deb` or `AppImage` | Read-aloud needs Speech Dispatcher and a voice: `sudo dnf install speech-dispatcher espeak-ng` on Fedora. The AppImage doesn't bring them along |

Want the newest changes? The
[`main-build`](https://github.com/Mischou01/Readlet/releases/tag/main-build) pre-release follows
`main`. Its APK installs over the regular one, and the other way round.

## Build it yourself

Readlet is made with [Tauri 2](https://v2.tauri.app), Rust, React and
[foliate-js](https://github.com/johnfactotum/foliate-js). The design and the reasons behind it are
in [docs/PLAN.md](docs/PLAN.md).

<details>
<summary><b>Set up, run and test</b></summary>

<br>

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

See [docs/SIGNING.md](docs/SIGNING.md) for signing release APKs.

</details>

## License

GPL-3.0-or-later. See [LICENSE](LICENSE). Third-party licenses: foliate-js (MIT), pdf.js
(Apache-2.0), Figtree, Literata, Newsreader and Atkinson Hyperlegible Next (SIL OFL), Lucide
(ISC).

The books in the pictures come from [Project Gutenberg](https://www.gutenberg.org).
