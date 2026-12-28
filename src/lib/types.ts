// Types shared with the Rust core (src-tauri/src). Field names follow the serde camelCase output.

export type BookFormat = 'epub' | 'mobi' | 'azw3' | 'fb2' | 'fbz' | 'cbz' | 'pdf'

/** A book's aura and accent, as `#rrggbb`. */
export interface Palette {
  light: [string, string, string]
  dark: [string, string, string]
  accent: string
  accentDark: string
}

/** A book file in the library and its cached metadata. */
export interface BookEntry {
  fingerprint: string
  /** Relative to the library folder, with `/` separators. */
  path: string
  format: BookFormat
  size: number
  drm: boolean
  addedAt: number
  modifiedAt: number
  metadataReady: boolean
  metadataError: string | null
  title: string | null
  authors: string[]
  series: string | null
  seriesIndex: number | null
  language: string | null
  publisher: string | null
  published: string | null
  description: string | null
  identifier: string | null
  /** The details the reader edited (as named in `BookMetadata`); the others are the book's own. */
  edited: string[]
  coverVersion: number | null
  palette: Palette | null
}

export interface BookMetadata {
  title?: string | null
  authors?: string[]
  series?: string | null
  seriesIndex?: number | null
  language?: string | null
  publisher?: string | null
  published?: string | null
  description?: string | null
  identifier?: string | null
}

/** Changes to a book's details: a value per changed field; null leaves the field blank. */
export type BookDetailsPatch = {
  [K in keyof BookMetadata]?: NonNullable<BookMetadata[K]> | null
}

/** A book Open Library knows, as listed in its search results (src-tauri/src/lookup.rs). */
export interface FoundBook {
  work: string
  edition: string | null
  title: string
  authors: string[]
  year: number | null
  publisher: string | null
  /** An Open Library cover id (see `openLibraryCover`). */
  cover: number | null
}

/** One Open Library edition's details beyond the search result. */
export interface FoundDetails {
  series: string | null
  seriesIndex: number | null
  publisher: string | null
  published: string | null
  language: string | null
  identifier: string | null
  /** Plain text, paragraphs separated by blank lines. */
  description: string | null
  cover: number | null
}

/** A free book in Project Gutenberg's catalogue (src-tauri/src/catalog.rs). */
export interface FreeBook {
  id: number
  title: string
  author: string | null
}

export type ReadingStatus = 'reading' | 'toRead' | 'finished' | 'setAside'
export const READING_STATUSES: readonly ReadingStatus[] = [
  'reading',
  'toRead',
  'finished',
  'setAside',
]

export type HighlightColor = 'butter' | 'peach' | 'mint' | 'sky' | 'lilac'
export const HIGHLIGHT_COLORS: readonly HighlightColor[] = [
  'butter',
  'peach',
  'mint',
  'sky',
  'lilac',
]

export interface Stamped<T> {
  value: T
  updatedAt: number
}

export interface Progress {
  cfi: string
  fraction: number
  label?: string
  updatedAt: number
}

export type AnnotationKind = 'highlight' | 'bookmark'

export interface Annotation {
  id: string
  /** A string rather than `AnnotationKind`: files written by newer versions may hold others. */
  kind: string
  cfi: string
  text: string
  color?: string
  note?: string
  /** A highlight made by adding a note, rather than picked: removing the note removes it. */
  fromNote?: boolean
  /** A bookmark's name, if the reader gave it one. */
  name?: string
  chapter?: string
  fraction?: number
  createdAt: number
  updatedAt: number
  deleted?: boolean
}

/** One time a book was read, or is being read (src-tauri/src/store/readings.rs). */
export interface Reading {
  id: string
  /** Missing when it isn't known. */
  startedAt?: number | null
  finished: boolean
  finishedAt?: number | null
  deleted?: boolean
}

/** A book's reading data, merged across devices. */
export interface BookRecord {
  fingerprint: string
  progress: Progress | null
  status: Stamped<string> | null
  annotations: Annotation[]
  /** Oldest first, a reading in progress last. Absent if there are none. */
  readings?: Reading[]
  /** Details the reader edited, by field; a null value leaves the field blank. */
  details?: Record<string, Stamped<unknown>>
  /** When the details were last reset to the book's own. */
  detailsResetAt?: number
}

export interface Session {
  id: string
  book: string
  start: number
  end: number
  activeMs: number
  startFraction: number
  endFraction: number
  words: number
}

export type GoalUnit = 'books' | 'minutes'

export interface YearlyGoal {
  unit: GoalUnit
  target: number
}

export interface Profile {
  dailyMinutes: Stamped<number> | null
  yearlyGoal: Stamped<YearlyGoal> | null
  /** Every yearly goal set so far, oldest first. Absent until one has been set. */
  goalHistory?: Stamped<YearlyGoal>[]
}

export interface Shelf {
  id: string
  name: string
  books: string[]
  updatedAt: number
  deleted?: boolean
}

export interface Resurfaced {
  highlight: string
  /** Local calendar day, `YYYY-MM-DD`. */
  day: string
}

export interface ScanReport {
  added: number
  updated: number
  removed: number
  total: number
}

export interface StoreChanges {
  books: string[]
  sessions: boolean
  profile: boolean
  shelves: boolean
  resurfaced: boolean
  /** Which books another device has, or its name, changed. */
  catalog: boolean
}

/** A book only other devices have (src-tauri/src/cards.rs): no file here, so it can't open. */
export interface ElsewhereBook extends BookEntry {
  /** The names of the devices that have it. */
  devices: string[]
}

/** A book this device asked the others for (src-tauri/src/sync/parcels.rs). */
export interface WantedBook {
  fingerprint: string
  askedAt: number
  /** It's being downloaded. */
  arriving: boolean
}

/** A dictionary that can be, or was, downloaded. */
export interface DictionaryInfo {
  id: string
  language: string
  name: string
  /** What downloading it takes. */
  bytes: number
  installed: boolean
  /** Installed, but this version of Readlet has a newer one. */
  outdated: boolean
}

/** What looking a word up on this device found, most likely meaning first. */
export interface LookedUp {
  entries: { word: string; partOfSpeech: string; definitions: string[] }[]
  /** The language of the dictionary they're from. */
  language: string | null
  /** A dictionary for the book's language that isn't on this device. */
  download: DictionaryInfo | null
}

export interface Device {
  id: string
  name: string
}

/** Where one device last was in a book. */
export interface DevicePosition {
  device: Device
  /** This device's own position. */
  own: boolean
  progress: Progress
}

/** How syncing reading data is going (src-tauri/src/sync). */
export interface SyncStatus {
  /** The connected service ("kDrive"), or null when sync is off. */
  service: string | null
  /** Where in it: "Private › Readlet". */
  folder: string | null
  syncing: boolean
  lastSyncedAt: number | null
  error: string | null
  /** The token was turned down: connecting again fixes it. */
  needsReconnect: boolean
}

export interface AppInfo {
  version: string
  deviceId: string
  deviceName: string
  libraryRoot: string | null
  /** The configured folder when it couldn't be opened. */
  missingLibraryRoot: string | null
  preferences: Record<string, unknown>
  platform: string
}

/** Errors from commands arrive as `{ kind, message }`. */
export interface AppError {
  kind: string
  message: string
}
