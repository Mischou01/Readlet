// The one place (with BookView.tsx) that talks to foliate-js. It turns foliate's loosely typed
// book objects into Readlet's types, so the rest of the app never depends on its API directly.

import {
  makeBook,
  UnsupportedTypeError,
  type Book,
  type Contributor,
  type LanguageMap,
  type Section,
  type TTS,
  type View,
} from 'foliate-js/view.js'
import { Overlayer } from 'foliate-js/overlayer.js'
import { collapse as collapseCFI, compare as compareCFI } from 'foliate-js/epubcfi.js'
import { FootnoteHandler } from 'foliate-js/footnotes.js'
import { htmlToText, guessFromFileName } from '../lib/text'
import { injectCsp } from './csp'
import { pdfTextDocument, type PdfTextItem } from './pdfText'
import type { BookEntry, BookFormat, BookMetadata } from '../lib/types'
import { bookUrl } from '../lib/urls'

export type {
  Book,
  Location,
  SearchExcerpt,
  SearchResult,
  TocItem,
  TTS,
  View,
} from 'foliate-js/view.js'
export { collapseCFI, compareCFI, FootnoteHandler, Overlayer }

const EXTENSIONS: Record<BookFormat, string> = {
  epub: '.epub',
  mobi: '.mobi',
  azw3: '.azw3',
  fb2: '.fb2',
  fbz: '.fb2.zip',
  cbz: '.cbz',
  pdf: '.pdf',
}

/** Raised for books Readlet knows it can't open, with a message for the reader. */
export class BookOpenError extends Error {
  readonly reason: 'drm' | 'missing' | 'unsupported' | 'damaged'
  constructor(reason: BookOpenError['reason'], message: string) {
    super(message)
    this.reason = reason
  }
}

/**
 * Loads a book's bytes through the `book://` scheme. foliate-js picks the parser partly from the
 * file name, so the name gets the canonical lowercase extension.
 */
export async function fetchBookFile(
  entry: Pick<BookEntry, 'fingerprint' | 'path' | 'format'>,
): Promise<File> {
  const response = await fetch(bookUrl(entry.fingerprint))
  if (response.status === 404) {
    throw new BookOpenError('missing', 'The book file is no longer in your library folder.')
  }
  if (!response.ok) throw new Error(`Couldn't load the book (${response.status})`)
  const blob = await response.blob()
  const base = (entry.path.split('/').pop() ?? 'book').replace(/(\.fb2)?\.[^.]+$/i, '')
  return new File([blob], base + EXTENSIONS[entry.format], { type: blob.type })
}

function harden(book: Book) {
  const target = book.transformTarget
  if (!target) return
  target.addEventListener('load', ((e: CustomEvent<{ isScript: boolean; allow: boolean }>) => {
    if (e.detail.isScript) e.detail.allow = false
  }) as EventListener)
  target.addEventListener('data', ((e: CustomEvent<{ data: unknown; type: string }>) => {
    const { detail } = e
    if (!/html/i.test(detail.type)) return
    detail.data = Promise.resolve(detail.data).then((data) =>
      typeof data === 'string' ? injectCsp(data, location.origin) : data,
    )
  }) as EventListener)
}

let pdfWorker: Worker | undefined

/**
 * Readlet starts the pdf.js worker itself rather than letting pdf.js load its own script, so the
 * polyfills pdf.js needs can run there first. One worker serves every PDF.
 */
async function loadPdfjs() {
  await import('./pdfjsPolyfills')
  const { makePDF } = await import('foliate-js/pdf.js')
  pdfWorker ??= new Worker(new URL('./pdfWorker.ts', import.meta.url), { type: 'module' })
  const { pdfjsLib } = globalThis as unknown as { pdfjsLib: PdfjsLib }
  pdfjsLib.GlobalWorkerOptions.workerPort = pdfWorker
  return { makePDF, pdfjsLib }
}

interface PdfFile {
  getPage(number: number): Promise<{ getTextContent(): Promise<{ items: PdfTextItem[] }> }>
}

interface PdfjsLib {
  GlobalWorkerOptions: { workerPort: Worker | null }
  getDocument(source: unknown): { promise: Promise<PdfFile> }
}

/**
 * Opens a PDF with foliate's adapter, which draws pages but gives no way to their text: search
 * and read-aloud need each section's `createDocument`, as other formats have. The adapter keeps
 * the opened file to itself, so it's caught on its way from pdf.js.
 */
async function makePdfBook(file: File): Promise<Book> {
  const { makePDF, pdfjsLib } = await loadPdfjs()
  const { getDocument } = pdfjsLib
  let opened: Promise<PdfFile> | undefined
  pdfjsLib.getDocument = (source) => {
    const task = getDocument(source)
    opened = task.promise
    return task
  }
  // makePDF() asks for the file before it first waits, so no other book's can be caught.
  const making = makePDF(file)
  pdfjsLib.getDocument = getDocument
  const book = await making
  const pdf = await opened
  if (pdf) {
    const language = bookLanguage(book)
    // A search asks for a page twice in a row: for its matches, then for their chapter.
    let last: { index: number; doc: Promise<Document> } | undefined
    const textOf = async (index: number) => {
      const page = await pdf.getPage(index + 1)
      return pdfTextDocument((await page.getTextContent()).items, language)
    }
    for (const [index, section] of book.sections.entries()) {
      section.createDocument = () => {
        if (last?.index !== index) last = { index, doc: textOf(index) }
        return last.doc
      }
    }
  }
  // An entry in the contents may lead nowhere, or to a web page: that isn't a reason to fail.
  const splitHref = book.splitTOCHref?.bind(book)
  if (splitHref) {
    book.splitTOCHref = async (href) => {
      try {
        return await splitHref(href)
      } catch {
        return []
      }
    }
  }
  drawPdfPagesInTurn(book)
  return book
}

/** The book's language as a valid tag; English when it doesn't say. */
function bookLanguage(book: Book): string {
  try {
    return Intl.getCanonicalLocales(firstString(book.metadata?.language))[0] ?? 'en'
  } catch {
    return 'en'
  }
}

async function isPdf(file: Blob): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, 5).arrayBuffer())
  return String.fromCharCode(...head) === '%PDF-'
}

/** Fired on a PDF page's document each time pdf.js has drawn it, text layer and all. */
export const PAGE_DRAWN = 'readlet-page-drawn'

/** pdf.js shrinks a page's root by 1/devicePixelRatio; this holds the ratio it drew with. */
export const PAGE_PIXEL_RATIO = '--readlet-pixel-ratio'

type PageDraw = { doc: Document; scale: number }
type PdfPage = { src: string; onZoom(o: PageDraw): Promise<void> }

/**
 * pdf.js draws a PDF page again at each zoom or resize, adding a text layer without removing the
 * old one, and nothing says when it's done. Overlapping draws could also finish out of order. Each
 * page draws once at a time, on cleared layers, at the latest scale, and says when it's done, so
 * highlights can be drawn over the new text.
 */
function drawPdfPagesInTurn(book: Book) {
  const drawing = new WeakMap<Document, { next: PageDraw | null }>()
  for (const section of book.sections) {
    const load = section.load.bind(section)
    section.load = (async () => {
      const page = (await load()) as unknown as PdfPage
      const onZoom: PdfPage['onZoom'] = async (o) => {
        const busy = drawing.get(o.doc)
        if (busy) {
          busy.next = o
          return
        }
        const state: { next: PageDraw | null } = { next: o }
        drawing.set(o.doc, state)
        for (let next = state.next; next; next = state.next) {
          state.next = null
          for (const layer of next.doc.querySelectorAll('.textLayer, .annotationLayer')) {
            layer.replaceChildren()
          }
          const ratio = devicePixelRatio
          await page.onZoom(next).catch((e) => console.warn('drawing a PDF page failed', e))
          next.doc.documentElement.style.setProperty(PAGE_PIXEL_RATIO, String(ratio))
          next.doc.dispatchEvent(new Event(PAGE_DRAWN))
        }
        drawing.delete(o.doc)
      }
      return { ...page, onZoom }
    }) as unknown as Section['load']
  }
}

export async function loadBook(file: File): Promise<Book> {
  try {
    const book = (await isPdf(file)) ? await makePdfBook(file) : await makeBook(file)
    harden(book)
    return book
  } catch (e) {
    if (e instanceof UnsupportedTypeError) {
      throw new BookOpenError('unsupported', 'Readlet can’t read this kind of file.')
    }
    console.warn('opening book failed', e)
    throw new BookOpenError('damaged', 'This book seems to be damaged, so it can’t be opened.')
  }
}

export function createView(): View {
  // Registers <foliate-view> as a side effect of importing view.js above.
  return document.createElement('foliate-view') as View
}

/** Splits a document into paragraphs and sentences to be read aloud. */
export async function createTts(doc: Document, highlight: (range: Range) => void): Promise<TTS> {
  const [{ TTS }, { textWalker }] = await Promise.all([
    import('foliate-js/tts.js'),
    import('foliate-js/text-walker.js'),
  ])
  return new TTS(doc, textWalker, highlight, 'sentence')
}

// -- Metadata ----------------------------------------------------------------------------------

const preferredLanguages = typeof navigator !== 'undefined' ? navigator.languages : []

function fromLanguageMap(value: LanguageMap | undefined): string | undefined {
  if (value == null) return undefined
  if (typeof value === 'string') return value
  for (const lang of preferredLanguages) {
    const exact = value[lang] ?? value[lang.split('-')[0] ?? '']
    if (exact) return exact
  }
  return Object.values(value)[0]
}

function contributorNames(value: Contributor | Contributor[] | undefined): string[] {
  const list = Array.isArray(value) ? value : value == null ? [] : [value]
  return list
    .map((c) => (typeof c === 'string' ? c : fromLanguageMap(c.name)))
    .filter((name): name is string => !!name && name.trim() !== '')
    .map((name) => name.trim())
}

function firstString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

/** PDFs made without a title often carry the name of the file they were made from. */
const SOURCE_FILE_NAME = /\.(indd|qxd|qxp|docx?|rtf|tex|dvi|pdf)$/i

/** Normalises foliate's per-format metadata into Readlet's shape. */
export function extractMetadata(
  book: Book,
  entry: Pick<BookEntry, 'path' | 'format'>,
): BookMetadata {
  const meta = book.metadata ?? {}
  const guess = guessFromFileName(entry.path)
  let title = fromLanguageMap(meta.title)?.trim()
  // Comic archives have no metadata; foliate uses the file name, extension and all.
  if (
    !title ||
    entry.format === 'cbz' ||
    title === entry.path.split('/').pop() ||
    SOURCE_FILE_NAME.test(title)
  )
    title = guess.title
  const authors = contributorNames(meta.author)
  const seriesList = meta.belongsTo?.series
  const series = Array.isArray(seriesList) ? seriesList[0] : seriesList
  const position = series?.position != null ? Number(series.position) : NaN
  const description = meta.description ? htmlToText(meta.description) : undefined
  return {
    title,
    authors: authors.length ? authors : guess.author ? [guess.author] : [],
    series: fromLanguageMap(series?.name) ?? null,
    seriesIndex: Number.isFinite(position) ? position : null,
    language: firstString(meta.language) ?? null,
    publisher: contributorNames(meta.publisher)[0] ?? null,
    published: meta.published ?? null,
    description: description || null,
    identifier: typeof meta.identifier === 'string' ? meta.identifier : null,
  }
}

/** Image types the Rust core decodes; anything else is rasterised here first. */
const DECODABLE = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp', ''])

async function rasterize(blob: Blob): Promise<Blob | null> {
  const url = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const width = img.naturalWidth || 600
    const height = img.naturalHeight || 900
    const scale = Math.min(1, 1200 / height)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(width * scale)
    canvas.height = Math.round(height * scale)
    canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height)
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** The cover as bytes the Rust core can decode, or `null` if the book has none. */
export async function extractCover(book: Book): Promise<Uint8Array | null> {
  let blob: Blob | null | undefined
  try {
    blob = await book.getCover?.()
  } catch {
    return null
  }
  if (!blob || blob.size === 0) return null
  if (!DECODABLE.has(blob.type)) blob = await rasterize(blob)
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null
}
