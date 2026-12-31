// The React wrapper around foliate-js's <foliate-view>. With foliate.ts, this is the only module
// that touches foliate-js (docs/PLAN.md §8). It renders the book, draws highlights, reports
// selections, taps and locations, and exposes navigation through a handle.

import { useEffect, useImperativeHandle, useRef, type CSSProperties, type Ref } from 'react'
import { useLatest } from '../lib/hooks'
import {
  collapseCFI,
  FootnoteHandler,
  Overlayer,
  PAGE_DRAWN,
  PAGE_PIXEL_RATIO,
  type Book,
  type Location,
  type SearchResult,
  type TocItem,
  type TTS,
  type View,
  createView,
  createTts,
} from './foliate'
import { placeInText } from './bookmarks'
import { findPassages } from './editions'
import { swipeOf, WheelTurns, type Edges } from './gestures'
import { trimToPage } from './pageSelection'
import { collectText, joinLines, textRects } from './passage'
import { trimRange } from './pdfText'
import type { Annotation } from '../lib/types'
import { touchZoneAt, type TapZone } from './tapZones'
import { chapterLabel } from './toc'
import {
  fitPageScale,
  MAX_ZOOM,
  normalizeZoom,
  parseViewportSize,
  scrollToKeep,
  stepZoom,
  type PageSize,
  type PageZoom,
} from './zoom'

export interface SelectionInfo {
  cfi: string
  text: string
  /** Where the selection starts, in window coordinates. */
  rect: DOMRect
  range: Range
}

export interface HighlightMark {
  cfi: string
  color: string
  /** It has a note: underlined, and hovering it reports it. */
  note: boolean
}

/** A highlight with a note under the pointer, in window coordinates. */
export interface NoteHover {
  cfi: string
  rect: DOMRect
}

export interface BookLayout {
  scrolled: boolean
  /** Column width limit in px. */
  maxInlineSize: number
  maxColumnCount: number
  /** Space above and below the text in px. */
  margin: number
  /** Space beside the text, as a CSS length (a percentage of the page). */
  gap: string
  animated: boolean
}

export interface BookViewHandle {
  next(): void
  prev(): void
  goLeft(): void
  goRight(): void
  /**
   * Scrolled text: scrolls by `dy` pixels (negative is up). With `turn`, goes on to the next
   * chapter (or back to the one before) when it's already at the edge.
   */
  scrollBy(dy: number, turn: boolean): void
  /** Goes to a chapter (href or index) or a position (CFI). */
  goTo(target: string | number): Promise<void>
  /**
   * Goes to a search match (a CFI) and marks it in `color`. The mark, and the page it's on, hold
   * through changes of layout (a window resized, new text settings) until the reader moves on.
   * Returns where it is, in window coordinates.
   */
  showMatch(cfi: string, color: string): Promise<DOMRect | null>
  goToFraction(fraction: number): Promise<void>
  /** Some of the text at a place in the book, to preview it; empty where there's none. */
  excerptAt(fraction: number): Promise<string>
  /** Streams search results, outlining matches in `color`; call the returned function to stop. */
  search(query: string, color: string, onResult: (result: SearchResult) => void): () => void
  clearSearch(): void
  deselect(): void
  /** Where the book's chapters start (once it's open), for the progress bar. */
  chapterStarts(): Promise<ChapterStart[]>
  /** Where the page on screen starts, for bookmarking it (a CFI). */
  pageStart(): string | null
  /** Where a position is in the book, whatever the size of the page showing it. */
  placeOf(cfi: string): Promise<BookPlace | null>
  /** The underlying view, for read-aloud. */
  view(): View | null
  /**
   * Read-aloud: the paragraph at `from`, or at the start of the page showing, as SSML. Nothing if
   * there's no text there. `highlight` is called with each sentence as it's reached.
   */
  speakFrom(highlight: (range: Range) => void, from?: Range): Promise<string | undefined>
  /** Read-aloud: the text being read (a chapter, or a page of a page-based book). */
  spokenText(highlight: (range: Range) => void): Promise<TTS>
  /** Read-aloud: goes on to the next text there is to read; false at the end of the book. */
  nextSpokenSection(highlight: (range: Range) => void): Promise<boolean>
  /** Read-aloud: whether a chapter ends with the text being read. */
  endsChapter(): boolean
  /** Marks the sentence being read aloud (or clears the mark) and keeps it on screen. */
  markSpeaking(range: Range | null, color: string): void
  /** Finds where another copy's highlights and bookmarks are in this one, by their text. */
  locate(annotations: readonly Annotation[]): Promise<LocatedAnnotation[]>
}

/** A position's place in the book: how far in it is (0–1), and its table of contents entry. */
export interface BookPlace {
  fraction: number
  item: TocItem | null
}

/** An annotation from another copy of the book, at its place in this one. */
export interface LocatedAnnotation {
  annotation: Annotation
  cfi: string
  fraction: number
  item: TocItem | null
}

/** A chapter's start, as a fraction of the book. */
export interface ChapterStart {
  fraction: number
  item: TocItem
  /** Top-level entries are the book's parts or chapters; deeper ones, their sections. */
  depth: number
}

export type { TapZone } from './tapZones'
export type { PageZoom } from './zoom'

/** How a page-based book is zoomed, as the reader sees it. */
export interface ZoomInfo {
  /** The pages' size as a factor of the fit-page size. */
  factor: number
  /** The pages are bigger than the view, so it scrolls. */
  overflowing: boolean
}

/** The screen showing within the current section (chapter), when the text is paginated. */
export interface SectionPages {
  current: number
  total: number
}

interface BookViewProps {
  book: Book
  initialLocation: string | null
  styles: string
  layout: BookLayout
  highlights: HighlightMark[]
  dark: boolean
  onReady(info: { fixedLayout: boolean }): void
  onError(error: unknown): void
  /**
   * A new position is showing. `reason` is foliate's: 'page', 'snap' and 'scroll' when the reader
   * turned or scrolled there, 'navigation' for a jump, 'anchor' when the page was laid out again.
   */
  onRelocate(location: Location, pages: SectionPages | null, reason: string | undefined): void
  /** A link in the book is about to take the reader elsewhere in it (footnotes stay put). */
  onLinkJump(): void
  onSelection(selection: SelectionInfo | null): void
  onHighlightClick(cfi: string, rect: DOMRect): void
  /** The pointer moved onto a highlight with a note, or off it (null). */
  onNoteHover(hover: NoteHover | null): void
  /** A footnote was opened (its page fills in shortly), or closed again (null). */
  onFootnote(footnote: { element: HTMLElement; rect: DOMRect } | null): void
  onExternalLink(href: string): void
  onActivity(): void
  /** The pointer moved over the page (reveals the chrome). */
  onPointerMove(): void
  onTap(zone: TapZone): void
  onKeyDown(event: KeyboardEvent): void
  /** Page-based books (PDF, comics, fixed layouts): how far the pages are zoomed. */
  zoom: PageZoom
  /** While zoomed: no sideways panning, and pinching or Ctrl+wheel leave the zoom alone. */
  viewLocked: boolean
  onZoomInfo(info: ZoomInfo): void
  /** A pinch or Ctrl+wheel asks for this zoom. */
  onZoomRequest(zoom: PageZoom): void
  /** A CSS filter for the pages of a PDF (dark pages in the dark themes). */
  pageFilter: string | null
  ref?: Ref<BookViewHandle>
}

/** What foliate puts before a CFI to name the outline of a search match there. */
const SEARCH_MARK = 'foliate-search:'
/** How much text a preview gets; what shows is up to the footer. */
const EXCERPT_CHARS = 200
/** Further than any page scrolls: its right (or bottom) edge. */
const FAR_EDGE = 1e6
/** Clicks this close to the window's sides turn pages even over text (for narrow windows). */
const EDGE_TAP_PX = 56
/** Where a tap turns the page when the text area is unknown (fixed layouts): the outer 22%. */
const EDGE_TAP_FRACTION = 0.22
/** How long a touch selection must hold still before its toolbar shows (handles may be moving). */
const TOUCH_SELECTION_SETTLE_MS = 350
/** How long a tap on the text waits for a second click before it counts as a tap. */
const DOUBLE_CLICK_MS = 260
/** Ctrl+wheel distance for one zoom step, and the pause before the next. */
const WHEEL_ZOOM_THRESHOLD = 40
const WHEEL_ZOOM_COOLDOWN_MS = 120
/** Zoomed in, "next" scrolls this much of the view before it turns the page. */
const ZOOMED_SCROLL_FRACTION = 0.85
/** Older engines can't centre content that overflows without cutting off its start. */
const SAFE_CENTER =
  typeof CSS !== 'undefined' && CSS.supports?.('justify-content', 'safe center') === true

/**
 * The box the text is laid out in. foliate's paginator puts each page's iframe in a `#container`
 * inside its (closed) shadow root; the iframe's ancestors lead there. Fixed layouts have none.
 */
function textAreaOf(doc: Document): Element | null {
  let el = doc.defaultView?.frameElement?.parentElement ?? null
  while (el && el.id !== 'container') el = el.parentElement
  return el
}

function applyLayout(view: View, layout: BookLayout) {
  const r = view.renderer
  // Setting some of these lays the whole section out again, even to the value it already has.
  const set = (name: string, value: string) => {
    if (r.getAttribute(name) !== value) r.setAttribute(name, value)
  }
  set('flow', layout.scrolled ? 'scrolled' : 'paginated')
  set('margin', `${layout.margin}px`)
  set('gap', layout.gap)
  set('max-inline-size', `${layout.maxInlineSize}px`)
  set('max-column-count', String(layout.maxColumnCount))
  r.toggleAttribute('animated', layout.animated)
}

/**
 * Where a book page (an iframe) is in the window, and how much it's scaled: fixed-layout pages
 * other than PDFs are drawn at their own size and shrunk or grown with a CSS transform, so points
 * inside them are in the page's own pixels.
 */
function frameBox(doc: Document): { left: number; top: number; scale: number } | null {
  const frame = doc.defaultView?.frameElement
  if (!(frame instanceof HTMLElement)) return null
  const rect = frame.getBoundingClientRect()
  const scale = frame.offsetWidth > 0 ? rect.width / frame.offsetWidth : 1
  return { left: rect.left, top: rect.top, scale: scale || 1 }
}

/** Translates a point in a book page (an iframe) into window coordinates. */
function toWindowPoint(x: number, y: number, doc: Document): { x: number; y: number } {
  const box = frameBox(doc)
  return box ? { x: box.left + x * box.scale, y: box.top + y * box.scale } : { x, y }
}

/** Translates a rect from a book page (an iframe) into window coordinates. */
function toWindowRect(rect: DOMRect, doc: Document): DOMRect {
  const box = frameBox(doc)
  return box
    ? new DOMRect(
        box.left + rect.left * box.scale,
        box.top + rect.top * box.scale,
        rect.width * box.scale,
        rect.height * box.scale,
      )
    : rect
}

function sectionPages(view: View): SectionPages | null {
  const { page, pages } = view.renderer
  if (view.isFixedLayout || view.renderer.getAttribute('flow') === 'scrolled') return null
  if (page === undefined || pages === undefined || pages < 3) return null
  const total = pages - 2
  return { current: Math.min(Math.max(page, 1), total), total }
}

// -- Zoom (page-based books) -------------------------------------------------------------------
// foliate's fixed-layout renderer (`<foliate-fxl>`) scales its pages by its `zoom` attribute
// ("fit-page", "fit-width" or a scale) and scrolls itself when they're bigger than the view.

interface PageFrame {
  frame: HTMLIFrameElement
  /** The size the page declares; `null` for the empty half of a spread. */
  size: PageSize | null
}

function pageSize(doc: Document, frame: HTMLIFrameElement): PageSize | null {
  const declared = parseViewportSize(
    doc.querySelector('meta[name="viewport"]')?.getAttribute('content'),
  )
  if (declared) return declared
  const root = doc.documentElement
  if (root?.localName === 'svg') {
    const [, , width, height] = (root.getAttribute('viewBox') ?? '').split(/\s+/).map(Number)
    if (width && height) return { width, height }
  }
  // Pages that don't declare a size (comic images) get an unscaled frame of the image's size.
  const width = parseFloat(frame.style.width)
  const height = parseFloat(frame.style.height)
  return width > 0 && height > 0 ? { width, height } : null
}

/** The pages on screen: one, or both halves of a spread. */
function visiblePages(view: View): PageFrame[] {
  const pages: PageFrame[] = []
  for (const { doc } of view.renderer.getContents()) {
    const frame = doc?.defaultView?.frameElement
    if (!(frame instanceof HTMLIFrameElement)) continue
    // The other half of a spread, on a screen too narrow to show both.
    if (frame.parentElement?.style.display === 'none') continue
    const blank = frame.style.display === 'none'
    pages.push({ frame, size: blank ? null : pageSize(doc, frame) })
  }
  return pages
}

/** The scale at which the pages on screen fit the view. */
function fitPage(view: View): number | null {
  const pages = visiblePages(view)
  const first = pages.find((p) => p.size)?.size
  if (!first) return null
  // An empty half of a spread takes the size of the page beside it, as the renderer does.
  const { width, height } = view.renderer.getBoundingClientRect()
  return fitPageScale(
    { width, height },
    pages.map((p) => p.size ?? first),
  )
}

/** The scale the pages are drawn at now. */
function currentScale(view: View): number | null {
  const page = visiblePages(view).find((p) => p.size)
  if (!page?.size) return null
  return page.frame.getBoundingClientRect().width / page.size.width
}

function zoomInfo(view: View): ZoomInfo {
  const r = view.renderer
  const fit = fitPage(view)
  const scale = currentScale(view)
  return {
    factor: fit && scale ? scale / fit : 1,
    overflowing: r.scrollHeight > r.clientHeight + 1 || r.scrollWidth > r.clientWidth + 1,
  }
}

/**
 * Zooms the pages. `focus` (a point in the view) stays where it is, as under a pinch. Returns
 * whether anything changed.
 */
function applyZoom(view: View, zoom: PageZoom, focus?: { x: number; y: number }): boolean {
  if (!view.isFixedLayout) return false
  const r = view.renderer
  let value: string
  if (typeof zoom === 'number') {
    const fit = fitPage(view)
    if (!fit) return false
    value = String(Math.round(fit * zoom * 10_000) / 10_000)
  } else value = zoom
  if ((r.getAttribute('zoom') ?? 'fit-page') === value) return false
  const before = currentScale(view)
  const page = visiblePages(view).find((p) => p.size)?.frame
  const box = r.getBoundingClientRect()
  const start = page?.getBoundingClientRect()
  // Pages taller than the view start at the top rather than being centred off the top edge (the
  // pages' own auto margins still centre them when they're smaller); pages wider than the view
  // are centred without cutting off their left edge.
  r.style.alignItems = 'flex-start'
  r.style.justifyContent = SAFE_CENTER ? 'safe center' : value === 'fit-page' ? '' : 'flex-start'
  r.setAttribute('zoom', value)
  const after = currentScale(view)
  const end = page?.isConnected ? page.getBoundingClientRect() : null
  if (focus && before && after && start && end) {
    const ratio = after / before
    r.scrollLeft += scrollToKeep(
      end.left - box.left,
      focus.x - (start.left - box.left),
      ratio,
      focus.x,
    )
    r.scrollTop += scrollToKeep(end.top - box.top, focus.y - (start.top - box.top), ratio, focus.y)
  }
  return true
}

/**
 * Moves a range's start past whitespace. Where a paragraph runs over a page break, the visible text
 * starts with the space before the page's first word, and that space is laid out at the end of the
 * previous page: going to it would show the wrong page.
 */
function skipLeadingSpace<T extends Range | Element>(anchor: T): T {
  if (!('startContainer' in anchor)) return anchor
  const { startContainer: node, startOffset } = anchor
  if (node.nodeType !== Node.TEXT_NODE) return anchor
  const text = node.nodeValue ?? ''
  let offset = startOffset
  while (offset < text.length && /\s/.test(text.charAt(offset))) offset++
  if (offset === startOffset || offset === text.length) return anchor
  const moved = anchor.cloneRange()
  moved.setStart(node, offset)
  return moved as T
}

/**
 * How marks blend with a page's paper, which is white whatever the theme (the view's variables
 * don't reach into its frame). A dark page is that paper inverted, marks included, so they're
 * inverted beforehand to come out in their own colours.
 */
function blendMarks(svg: SVGElement, darkPage: boolean) {
  svg.style.setProperty('--overlayer-highlight-opacity', darkPage ? '0.3' : '1')
  svg.style.setProperty('--overlayer-highlight-blend-mode', darkPage ? 'normal' : 'multiply')
  svg.style.filter = darkPage ? 'invert(1) hue-rotate(180deg)' : ''
  svg.style.mixBlendMode = darkPage ? 'multiply' : ''
}

/**
 * foliate's fixed-layout renderer gives its pages no overlayer to draw highlights on (its
 * getContents() leaves them as a TODO), so highlights in PDFs were saved but never shown. Each page
 * gets one here, made by the view's own `create-overlayer` handler as the text renderer does.
 */
function overlayFixedPages(
  view: View,
  darkPages: () => boolean,
): (doc: Document, index: number) => void {
  const r = view.renderer
  const pages = new WeakMap<Document, { index: number; overlayer: { element: SVGElement } }>()
  const getContents = r.getContents.bind(r)
  r.getContents = () => getContents().map((c) => ({ ...c, ...(c.doc && pages.get(c.doc)) }))
  return (doc, index) => {
    const attach = (overlayer: { element: SVGElement }) => {
      blendMarks(overlayer.element, darkPages())
      // Highlights are drawn at client rects, which are already shrunk by the page's own scale.
      const ratio = `var(${PAGE_PIXEL_RATIO}, 1)`
      Object.assign(overlayer.element.style, {
        transform: `scale(${ratio})`,
        transformOrigin: '0 0',
        width: `calc(100% / ${ratio})`,
        height: `calc(100% / ${ratio})`,
      })
      doc.body.append(overlayer.element)
      pages.set(doc, { index, overlayer })
    }
    r.dispatchEvent(new CustomEvent('create-overlayer', { detail: { doc, index, attach } }))
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg'

/** A highlight with a dotted underline, which says there's a note to read. */
function drawNoted(rects: DOMRectList, color: string, dark: boolean): SVGElement {
  const g = document.createElementNS(SVG_NS, 'g')
  g.append(Overlayer.highlight(rects, { color }))
  const line = document.createElementNS(SVG_NS, 'g')
  line.setAttribute('stroke', dark ? 'rgba(255,255,255,0.55)' : 'rgba(0,0,0,0.45)')
  line.setAttribute('stroke-width', '1.5')
  line.setAttribute('stroke-dasharray', '2 3')
  for (const { left, right, bottom, width } of Array.from(rects)) {
    if (!width) continue
    const l = document.createElementNS(SVG_NS, 'line')
    l.setAttribute('x1', String(left))
    l.setAttribute('x2', String(right))
    l.setAttribute('y1', String(bottom - 1))
    l.setAttribute('y2', String(bottom - 1))
    line.append(l)
  }
  g.append(line)
  return g
}

/** The annotation foliate-js draws for a highlight. */
const markAnnotation = ({ cfi, color, note }: HighlightMark) => ({
  value: cfi,
  color,
  kind: note ? 'note' : undefined,
})

type HitTest = (point: { x: number; y: number }) => [string?, Range?]

function firstVisibleRect(range: Range): DOMRect {
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0)
  return rects[0] ?? range.getBoundingClientRect()
}

/** How far the content is scrolled; null if it doesn't scroll (a page that fits the view). */
function scrollEdges(view: View): Edges | null {
  const r = view.renderer
  if (view.isFixedLayout) {
    const max = r.scrollHeight - r.clientHeight
    return max > 2 ? { start: r.scrollTop <= 2, end: r.scrollTop >= max - 2 } : null
  }
  if (r.getAttribute('flow') !== 'scrolled') return null
  const { start = 0, end = 0, viewSize = 0 } = r
  return { start: start <= 2, end: viewSize - end <= 2 }
}

/** How far a zoomed page is panned sideways; at both edges when it can't be. */
function panEdges(view: View, locked: boolean): { left: boolean; right: boolean } {
  const r = view.renderer
  const max = r.scrollWidth - r.clientWidth
  if (locked || max <= 2) return { left: true, right: true }
  return { left: r.scrollLeft <= 2, right: r.scrollLeft >= max - 2 }
}

const hasText = (doc: Document) => !!doc.body?.textContent?.trim()

/**
 * The paragraph at `range`, as SSML. tts.js throws when nothing readable follows the range (on a
 * page that is only an image, such as a cover); then there's nothing here and reading moves on.
 */
function speakableFrom(tts: TTS, range: Range): string | undefined {
  try {
    return tts.from(range)
  } catch (e) {
    if (e instanceof TypeError) return undefined
    throw e
  }
}

/**
 * WebKit fills the space around selected paragraphs too. Pages that can mark the selection as a
 * custom highlight instead, which covers only text (see readingStyles.ts).
 */
function paintSelection(doc: Document) {
  const page = doc.defaultView as (Window & typeof globalThis) | null
  const selection = doc.getSelection()
  if (!page?.CSS.highlights) return
  doc.documentElement.toggleAttribute('data-paints-selection', true)
  const ranges = selection?.rangeCount ? [selection.getRangeAt(0)] : []
  page.CSS.highlights.set('selected', new page.Highlight(...ranges))
}

/**
 * Marks tables too wide for the page (`data-wide`, see readingStyles.ts), now and after each change
 * of layout: a table can't be narrower than its longest words, and what sticks out would be printed
 * over the pages that follow.
 */
function fitTables(doc: Document) {
  const page = doc.defaultView as (Window & typeof globalThis) | null
  if (!page) return
  const tables = [...doc.querySelectorAll('table')].filter(
    (t) => !t.parentElement?.closest('table'),
  )
  const observer = new page.ResizeObserver(() => {
    const room = doc.body.clientWidth
    for (const table of tables) {
      table.removeAttribute('data-wide')
      table.style.removeProperty('zoom')
      if (table.offsetWidth <= room + 1) continue
      table.setAttribute('data-wide', '')
      // Too many columns even with their words broken up.
      if (table.offsetWidth > room + 1) {
        table.style.setProperty('zoom', String(room / table.offsetWidth))
      }
    }
  })
  // The page as well: a table at its narrowest keeps its size when the page gets narrower.
  if (tables.length > 0) for (const el of [doc.body, ...tables]) observer.observe(el)
}

/** What tts.js needs to split text into sentences: a language, and no line breaks in the source. */
function prepareSpeech(doc: Document, view: View) {
  const root = doc.documentElement
  if (!root.lang && !root.getAttribute('xml:lang')) root.lang = view.language?.canonical || 'en'
  joinLines(doc.body)
}

export function BookView(props: BookViewProps) {
  const { book, styles, layout, highlights, dark, ref } = props
  const container = useRef<HTMLDivElement>(null)
  const viewRef = useRef<View | null>(null)
  const ready = useRef(false)
  const marks = useRef(new Map<string, HighlightMark>())
  const speaking = useRef<{ cfi: string; color: string } | null>(null)
  /**
   * The page of a page-based book being read aloud. It's read from its section's own document, as
   * pages on screen come and go, and a PDF's text is drawn again at each new size.
   */
  const spoken = useRef<{ index: number; doc: Document } | null>(null)
  /** Which section each page document on screen shows. */
  const pageIndex = useRef(new WeakMap<Document, number>())
  /** The places a search has found, to outline them again on a page that's drawn again. */
  const matches = useRef<string[]>([])
  /** The search under way, or the last one. */
  const searching = useRef(Promise.resolve())
  /** Counts searches, started and stopped: one goes on only while it's the latest. */
  const searchRun = useRef(0)
  /** The search match gone to, while it's marked. */
  const found = useRef<{ cfi: string; range: Range | null; color: string } | null>(null)
  /** The section `placeOf` last read: a book's highlights are looked up in order, many to one. */
  const placed = useRef<{ section: Book['sections'][number]; doc: Document } | null>(null)
  /** The section last previewed (`excerptAt`), since dragging mostly stays in one. */
  const excerpted = useRef<{ index: number; text: string } | null>(null)
  /** Where the zoom asked for by a pinch or Ctrl+wheel was centred, in the view. */
  const pendingFocus = useRef<{ x: number; y: number } | null>(null)
  const callbacks = useLatest(props)
  const initialLocation = useRef(props.initialLocation)
  const initialStyles = useLatest(styles)
  const initialLayout = useLatest(layout)

  /** Where a zoomed page turned to should be scrolled: to its top, or (going back) its bottom. */
  const landing = useRef<{ at: 'top' | 'bottom'; left: number } | null>(null)

  /**
   * Turns the page forward (1) or back (-1), in scrolled text at the chapter's edge to the next
   * chapter. A zoomed page starts at its top, or its bottom going back, scrolled across to `left`.
   */
  const turn = (direction: 1 | -1, left?: number) => {
    const view = viewRef.current
    if (!view) return
    if (view.isFixedLayout) {
      landing.current = {
        at: direction > 0 ? 'top' : 'bottom',
        left: left ?? view.renderer.scrollLeft,
      }
    }
    void (direction > 0 ? view.next() : view.prev())
  }

  /** Turns the page, but zoomed into one, scrolls down (or up) a screen until it's at its edge. */
  const advance = (direction: 1 | -1) => {
    const view = viewRef.current
    if (!view) return
    const r = view.renderer
    if (view.isFixedLayout && r.scrollHeight - r.clientHeight > 2) {
      const max = r.scrollHeight - r.clientHeight
      const behavior = callbacks.current.layout.animated ? 'smooth' : 'auto'
      const step = r.clientHeight * ZOOMED_SCROLL_FRACTION
      if (direction > 0 ? r.scrollTop < max - 2 : r.scrollTop > 2) {
        r.scrollBy({ top: direction * step, behavior })
        return
      }
    }
    turn(direction)
  }
  const rtl = () => viewRef.current?.book.dir === 'rtl'

  /** Takes a passing mark (read-aloud, a search match) off; a highlight it covered comes back. */
  const unmark = (cfi: string) => {
    const view = viewRef.current
    if (!view) return
    const mark = marks.current.get(cfi)
    void (mark ? view.addAnnotation(markAnnotation(mark)) : view.deleteAnnotation({ value: cfi }))
  }
  const clearFound = () => {
    if (found.current) unmark(found.current.cfi)
    found.current = null
  }

  /** The sections on screen in a page-based book, in order. */
  const shownPages = (view: View): number[] =>
    visiblePages(view)
      .filter((p) => p.size)
      .map((p) => p.frame.contentDocument && pageIndex.current.get(p.frame.contentDocument))
      .filter((index) => index != null)
      .sort((a, b) => a - b)

  /** Puts a page of a page-based book on screen, if it isn't there. */
  const showPage = async (view: View, index: number) => {
    const shown = shownPages(view)
    if (shown.includes(index)) return
    const inSpread = view.renderer
      .getContents()
      .some(({ doc }) => doc && pageIndex.current.get(doc) === index)
    // The other half of a spread, on a screen that shows one: going there wouldn't be reported.
    if (inSpread) await (index > (shown[0] ?? 0) ? view.next() : view.prev())
    else await view.renderer.goTo?.({ index })
  }

  /** Has read-aloud read a page of a page-based book; false if there's no text on it. */
  const speakPage = async (view: View, index: number, highlight: (range: Range) => void) => {
    const doc = await view.book.sections[index]?.createDocument?.()
    if (!doc) return false
    prepareSpeech(doc, view)
    view.tts = await createTts(doc, highlight)
    spoken.current = { index, doc }
    return hasText(doc)
  }

  const spokenText = async (highlight: (range: Range) => void): Promise<TTS> => {
    const view = viewRef.current
    if (!view) throw new Error('the book isn’t open yet')
    if (!view.isFixedLayout) {
      const doc = view.renderer.getContents()[0]?.doc
      if (doc) prepareSpeech(doc, view)
      await view.initTTS('sentence', highlight)
    } else if (!spoken.current) {
      await speakPage(view, shownPages(view)[0] ?? 0, highlight)
    }
    if (!view.tts) throw new Error('this book can’t be read aloud')
    return view.tts
  }

  /** Goes to a chapter (href or index) or a position (CFI); for a CFI, returns its range. */
  const goTo = async (target: string | number): Promise<Range | null> => {
    const view = viewRef.current
    if (!view) return null
    const resolved =
      typeof target === 'string' && target.startsWith('epubcfi(')
        ? view.resolveNavigation(target)
        : undefined
    const anchor = resolved?.anchor
    if (resolved && anchor && view.renderer.goTo) {
      let range: Range | null = null
      // Bookmarks saved before pageStart() skipped the space at a page break still land right.
      await view.renderer.goTo({
        index: resolved.index,
        anchor: (doc) => {
          const target = skipLeadingSpace(anchor(doc))
          if ('startContainer' in target) range = target
          return target
        },
      })
      return range
    }
    await view.goTo(target)
    return null
  }

  useImperativeHandle(
    ref,
    () => ({
      next: () => advance(1),
      prev: () => advance(-1),
      goLeft: () => advance(rtl() ? 1 : -1),
      goRight: () => advance(rtl() ? -1 : 1),
      scrollBy: (dy, turns) => {
        const view = viewRef.current
        const edges = view && scrollEdges(view)
        if (edges && (dy > 0 ? edges.end : edges.start)) {
          if (turns) turn(dy > 0 ? 1 : -1)
          return
        }
        const doc = view?.renderer.getContents()[0]?.doc
        if (doc) textAreaOf(doc)?.scrollBy({ top: dy })
      },
      goTo: async (target) => {
        await goTo(target)
      },
      showMatch: async (cfi, color) => {
        clearFound()
        const range = await goTo(cfi)
        const view = viewRef.current
        if (!view) return null
        found.current = { cfi, range, color }
        void view.addAnnotation({ value: cfi, color, kind: 'found' })
        const doc = range?.startContainer.ownerDocument
        return range && doc ? toWindowRect(range.getBoundingClientRect(), doc) : null
      },
      goToFraction: async (fraction) => {
        await viewRef.current?.goToFraction(fraction)
      },
      excerptAt: async (fraction) => {
        const view = viewRef.current
        if (!view) return ''
        const starts = view.getSectionFractions()
        const last = view.book.sections.length - 1
        const index = Math.min(
          last,
          Math.max(
            0,
            starts.findLastIndex((f) => f <= fraction),
          ),
        )
        if (excerpted.current?.index !== index) {
          const doc = await view.book.sections[index]?.createDocument?.()
          const body = doc?.createRange()
          body?.selectNodeContents(doc!.body)
          const text = body ? collectText(body).text.replace(/\s+/g, ' ').trim() : ''
          excerpted.current = { index, text }
        }
        const { text } = excerpted.current
        const [start = 0, end = 1] = starts.slice(index, index + 2)
        // Page-based books show the whole page from its start.
        const within = view.isFixedLayout ? 0 : (fraction - start) / (end - start || 1)
        const at = text.lastIndexOf(' ', within * text.length) + 1
        return text.slice(at, at + EXCERPT_CHARS)
      },
      search: (query, color, onResult) => {
        const view = viewRef.current
        clearFound()
        matches.current = []
        const run = ++searchRun.current
        const stopped = () => searchRun.current !== run
        if (view) {
          // One at a time: a stopped search still outlines the matches of the section it was in,
          // and has to take them off before the next one adds its own.
          searching.current = searching.current.then(async () => {
            if (stopped()) return
            for await (const result of view.search({ query, drawOptions: { color } })) {
              if (stopped()) break
              // Name result groups the way the toolbar names chapters ("Book I · Chapter IV").
              const first = typeof result === 'object' && 'subitems' in result && result.subitems[0]
              if (first) {
                matches.current.push(...result.subitems.map((m) => m.cfi))
                const item = await view.getTOCItemOf(first.cfi)
                if (stopped()) break
                onResult({
                  ...result,
                  label: chapterLabel(view.book.toc ?? [], item) ?? result.label,
                })
              } else onResult(result)
            }
            if (stopped()) view.clearSearch()
          })
          searching.current = searching.current.catch((e) => console.warn('search failed', e))
        }
        return () => {
          if (!stopped()) searchRun.current++
        }
      },
      clearSearch: () => {
        // The search sheet stops its search only once it has slid away; by then it could have
        // finished, and outlined its matches after they were cleared here.
        searchRun.current++
        matches.current = []
        viewRef.current?.clearSearch()
      },
      deselect: () => viewRef.current?.deselect(),
      chapterStarts: async () => {
        const view = viewRef.current
        if (!view) return []
        const fractions = view.getSectionFractions()
        const starts: ChapterStart[] = []
        // Entries that share a section (anchors within one file) can't be placed more precisely
        // than the section's start; the first of them names it.
        const placed = new Set<number>()
        const sectionOf = async (item: TocItem) => {
          if (!item.href) return undefined
          try {
            return (await view.resolveNavigation(item.href))?.index
          } catch {
            // It leads nowhere, or out of the book.
            return undefined
          }
        }
        const walk = async (items: readonly TocItem[], depth: number) => {
          const sections = await Promise.all(items.map(sectionOf))
          for (const [i, item] of items.entries()) {
            const index = sections[i]
            const fraction = index === undefined ? undefined : fractions[index]
            if (index !== undefined && fraction !== undefined && !placed.has(index)) {
              placed.add(index)
              starts.push({ fraction, item, depth })
            }
            if (item.subitems?.length) await walk(item.subitems, depth + 1)
          }
        }
        await walk(view.book.toc ?? [], 0)
        return starts.sort((a, b) => a.fraction - b.fraction)
      },
      pageStart: () => {
        const view = viewRef.current
        const location = view?.lastLocation
        if (!view || !location?.cfi) return null
        const index = view.renderer.getContents()[0]?.index
        // Fixed layouts have no text range: the page is its own position.
        if (!location.range || index === undefined) return collapseCFI(location.cfi)
        const start = skipLeadingSpace(location.range).cloneRange()
        start.collapse(true)
        return view.getCFI(index, start)
      },
      placeOf: async (cfi) => {
        const view = viewRef.current
        const resolved = view?.resolveNavigation(cfi)
        if (!view || !resolved) return null
        const { index, anchor } = resolved
        const [start = 0, end = 1] = view.getSectionFractions().slice(index, index + 2)
        const section = view.isFixedLayout ? undefined : view.book.sections[index]
        const kept = placed.current?.section === section ? placed.current?.doc : undefined
        const doc = kept ?? (await section?.createDocument?.())
        if (section && doc) placed.current = { section, doc }
        // A page of a page-based book is a position of its own.
        if (!doc || !anchor) {
          return { fraction: start, item: view.getProgressOf(index).tocItem ?? null }
        }
        const { within, range } = placeInText(doc, anchor(doc))
        return {
          fraction: Math.min(1, start + within * (end - start)),
          item: view.getProgressOf(index, range).tocItem ?? null,
        }
      },
      view: () => viewRef.current,
      speakFrom: async (highlight, from) => {
        const view = viewRef.current
        if (!view?.isFixedLayout) {
          const tts = await spokenText(highlight)
          const range = from ?? view?.lastLocation?.range
          return range ? speakableFrom(tts, range) : tts.start()
        }
        const selected = from?.startContainer.ownerDocument
        const index = (selected && pageIndex.current.get(selected)) ?? shownPages(view)[0] ?? 0
        await speakPage(view, index, highlight)
        const tts = await spokenText(highlight)
        const doc = spoken.current?.doc
        if (!from || !doc) return tts.start()
        const range = view.resolveNavigation(view.getCFI(index, from))?.anchor?.(doc)
        return range && 'startContainer' in range ? speakableFrom(tts, range) : tts.start()
      },
      spokenText,
      nextSpokenSection: async (highlight) => {
        const view = viewRef.current
        if (!view) return false
        if (!view.isFixedLayout) {
          const before = view.renderer.getContents()[0]?.index
          await view.renderer.nextSection?.()
          const after = view.renderer.getContents()[0]?.index
          return after !== undefined && after !== before
        }
        const { sections } = view.book
        for (let i = (spoken.current?.index ?? -1) + 1; i < sections.length; i++) {
          // Pages without text (pictures, scans) are passed over without showing each.
          if (!(await speakPage(view, i, highlight))) continue
          await showPage(view, i)
          return true
        }
        return false
      },
      endsChapter: () => {
        const view = viewRef.current
        const index = spoken.current?.index
        if (!view?.isFixedLayout || index === undefined) return true
        if (index + 1 >= view.book.sections.length) return true
        return view.getProgressOf(index).tocItem?.id !== view.getProgressOf(index + 1).tocItem?.id
      },
      markSpeaking: (range, color) => {
        const view = viewRef.current
        if (!view) return
        if (speaking.current) unmark(speaking.current.cfi)
        speaking.current = null
        if (!range) {
          spoken.current = null
          return
        }
        const doc = range.startContainer.ownerDocument
        const index =
          doc && doc === spoken.current?.doc
            ? spoken.current.index
            : ((doc && pageIndex.current.get(doc)) ?? view.renderer.getContents()[0]?.index)
        if (index === undefined) return
        const cfi = view.getCFI(index, view.isFixedLayout ? trimRange(range) : range)
        speaking.current = { cfi, color }
        void view.addAnnotation({ value: cfi, color, kind: 'speaking' })
        void view.renderer.scrollToAnchor?.(range)
      },
      locate: async (annotations) => {
        const view = viewRef.current
        if (!view) return []
        const places = await findPassages(
          annotations,
          view.book.sections,
          view.getSectionFractions(),
        )
        const located: LocatedAnnotation[] = []
        for (const annotation of annotations) {
          const place = places.get(annotation.id)
          if (!place) continue
          const range = view.isFixedLayout ? trimRange(place.range) : place.range
          if (annotation.kind === 'bookmark') range.collapse(true)
          const cfi = view.getCFI(place.index, range)
          const item = (await view.getTOCItemOf(cfi)) ?? null
          located.push({ annotation, cfi, fraction: place.fraction, item })
        }
        return located
      },
    }),
    // `advance` reads everything through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  // Open the book once per book object.
  useEffect(() => {
    const host = container.current
    if (!host) return
    const view = createView()
    viewRef.current = view
    ready.current = false
    view.setAttribute('autohide-cursor', '')
    view.style.cssText = 'display:block;width:100%;height:100%'
    host.append(view)

    let cancelled = false
    let highlightClicked = false
    let textArea: Element | null = null
    let lastLinkRect = new DOMRect()
    let overlayPage: ((doc: Document, index: number) => void) | null = null
    let hoveredNote: string | null = null
    const setHoveredNote = (hover: NoteHover | null) => {
      if ((hover?.cfi ?? null) === hoveredNote) return
      hoveredNote = hover?.cfi ?? null
      callbacks.current.onNoteHover(hover)
    }
    const wheelTurns = new WheelTurns()
    let pendingTap: ReturnType<typeof setTimeout> | undefined
    const cancelPendingTap = () => clearTimeout(pendingTap)
    /** Whether the last press was a finger rather than a mouse or pen. */
    let touch = false
    let settleSelection: ReturnType<typeof setTimeout> | undefined
    /** The text on the page showing (paginated text). */
    let pageRange: Range | null = null
    /** How far the page showing is scrolled, to put it back if a selection moves it. */
    let pageScroll: { left: number; top: number } | null = null
    const paginatedText = () => !view.isFixedLayout && !callbacks.current.layout.scrolled
    const footnotes = new FootnoteHandler()

    const onWheel = (e: WheelEvent) => {
      callbacks.current.onActivity()
      if (view.isFixedLayout && e.ctrlKey) return
      const edges = scrollEdges(view)
      const sideways = Math.abs(e.deltaX) >= Math.abs(e.deltaY)
      // Across content that scrolls, the wheel pans.
      if (edges && sideways) return
      const direction = wheelTurns.push(sideways ? e.deltaX : e.deltaY, performance.now(), edges)
      if (direction) turn(direction)
    }

    // foliate turns the pages of paginated text under the finger. Page-based books turn with a
    // sideways swipe, and scrolled text goes on to the next chapter with a swipe at its end.
    let swipe: {
      x: number
      y: number
      edges: Edges | null
      pan: ReturnType<typeof panEdges>
    } | null = null
    const onSwipeStart = (e: TouchEvent) => {
      const finger = e.touches[0]
      swipe =
        finger && e.touches.length === 1 && !paginatedText()
          ? {
              x: finger.screenX,
              y: finger.screenY,
              edges: scrollEdges(view),
              pan: panEdges(view, callbacks.current.viewLocked),
            }
          : null
    }
    const onSwipeEnd = (e: TouchEvent, doc: Document | null) => {
      const from = swipe
      const finger = e.changedTouches[0]
      swipe = null
      if (!from || !finger || (doc && !doc.getSelection()?.isCollapsed)) return
      const direction = swipeOf(finger.screenX - from.x, finger.screenY - from.y)
      if (view.isFixedLayout) {
        if (direction === 'left' && from.pan.right) turn(rtl() ? -1 : 1, 0)
        else if (direction === 'right' && from.pan.left) turn(rtl() ? 1 : -1, FAR_EDGE)
      } else if (direction === 'up' && from.edges?.end) turn(1)
      else if (direction === 'down' && from.edges?.start) turn(-1)
    }
    const onSwipeCancel = () => {
      swipe = null
    }
    const onHostSwipeEnd = (e: TouchEvent) => onSwipeEnd(e, null)

    // Pages turn from the margins beside the text; a click on the text itself shows the chrome.
    const zoneAt = (x: number, y: number): TapZone => {
      const box = host.getBoundingClientRect()
      if (touch) return touchZoneAt(x, y, box)
      const text = textArea?.isConnected ? textArea.getBoundingClientRect() : null
      const left = text
        ? Math.max(text.left, box.left + EDGE_TAP_PX)
        : box.left + box.width * EDGE_TAP_FRACTION
      const right = text
        ? Math.min(text.right, box.right - EDGE_TAP_PX)
        : box.right - box.width * EDGE_TAP_FRACTION
      return x < left ? 'left' : x > right ? 'right' : 'center'
    }

    const onHostPointerDown = (e: PointerEvent) => {
      touch = e.pointerType === 'touch'
    }
    // Clicks in the margins land on the view itself, outside the page's iframe.
    const onHostClick = (e: MouseEvent) => {
      callbacks.current.onActivity()
      callbacks.current.onTap(zoneAt(e.clientX, e.clientY))
    }

    // Ctrl+wheel (and touchpad pinches, which arrive as it) zooms page-based books a step at a time.
    let wheelZoom = 0
    let wheelZoomLockedUntil = 0
    const onWheelZoom = (e: WheelEvent, doc: Document | null) => {
      if (!e.ctrlKey || !view.isFixedLayout) return
      e.preventDefault()
      if (callbacks.current.viewLocked) return
      const now = performance.now()
      if (now < wheelZoomLockedUntil) return
      wheelZoom += e.deltaY
      if (Math.abs(wheelZoom) < WHEEL_ZOOM_THRESHOLD) return
      const box = view.renderer.getBoundingClientRect()
      const at = doc ? toWindowPoint(e.clientX, e.clientY, doc) : { x: e.clientX, y: e.clientY }
      pendingFocus.current = { x: at.x - box.left, y: at.y - box.top }
      callbacks.current.onZoomRequest(stepZoom(zoomInfo(view).factor, wheelZoom < 0 ? 1 : -1))
      wheelZoom = 0
      wheelZoomLockedUntil = now + WHEEL_ZOOM_COOLDOWN_MS
    }
    const onHostWheel = (e: WheelEvent) => onWheelZoom(e, null)

    // Pinching a page-based book: the view scales under the fingers, and the pages are drawn at
    // the new size when they let go.
    let pinch: { distance: number; factor: number; ratio: number; x: number; y: number } | null =
      null
    const spread = (t: TouchList) => {
      const [a, b] = [t[0], t[1]]
      return a && b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0
    }
    const endPinch = () => {
      if (!pinch) return
      const { factor, ratio, x, y } = pinch
      pinch = null
      const r = view.renderer
      r.style.transform = ''
      r.style.transformOrigin = ''
      pendingFocus.current = { x, y }
      callbacks.current.onZoomRequest(normalizeZoom(factor * ratio))
    }

    const drawMarks = () => {
      for (const mark of marks.current.values()) void view.addAnnotation(markAnnotation(mark))
      // Page-based books only have something to draw on once a page is drawn, which can be after
      // it's gone to.
      if (!view.isFixedLayout) return
      for (const cfi of matches.current) void view.addAnnotation({ value: SEARCH_MARK + cfi })
      for (const [mark, kind] of [
        [found.current, 'found'],
        [speaking.current, 'speaking'],
      ] as const) {
        if (mark) void view.addAnnotation({ value: mark.cfi, color: mark.color, kind })
      }
    }
    const attachToPage = (doc: Document, index: number) => {
      pageIndex.current.set(doc, index)
      textArea = textAreaOf(doc) ?? textArea
      if (!view.isFixedLayout) fitTables(doc)
      if (overlayPage) {
        // A PDF page's text comes later, and again at each new size: its marks follow it.
        if (doc.querySelector('.textLayer')) {
          let overlaid = false
          doc.addEventListener(PAGE_DRAWN, () => {
            if (overlaid) drawMarks()
            else overlayPage?.(doc, index)
            overlaid = true
          })
        } else overlayPage(doc, index)
      }
      doc.addEventListener('wheel', (e) => onWheelZoom(e, doc), { passive: false })
      doc.addEventListener(
        'touchstart',
        (e) => {
          if (e.touches.length !== 2 || !view.isFixedLayout || callbacks.current.viewLocked) return
          const [a, b] = [e.touches[0], e.touches[1]]
          if (!a || !b) return
          const box = view.renderer.getBoundingClientRect()
          const at = toWindowPoint((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2, doc)
          pinch = {
            distance: spread(e.touches),
            factor: zoomInfo(view).factor,
            ratio: 1,
            x: at.x - box.left,
            y: at.y - box.top,
          }
          view.renderer.style.transformOrigin = `${pinch.x}px ${pinch.y}px`
        },
        { passive: true },
      )
      doc.addEventListener(
        'touchmove',
        (e) => {
          if (!pinch || e.touches.length !== 2 || pinch.distance === 0) return
          e.preventDefault()
          const raw = spread(e.touches) / pinch.distance
          // Out to the fit-page size (with a little give) and in to the largest zoom.
          pinch.ratio = Math.min(MAX_ZOOM / pinch.factor, Math.max(0.85 / pinch.factor, raw))
          view.renderer.style.transform = `scale(${pinch.ratio})`
        },
        { passive: false },
      )
      doc.addEventListener('touchstart', onSwipeStart, { passive: true })
      doc.addEventListener('touchend', (e) => onSwipeEnd(e, doc))
      doc.addEventListener('touchcancel', onSwipeCancel)
      doc.addEventListener('touchend', endPinch)
      doc.addEventListener('touchcancel', endPinch)
      const reportSelection = () => {
        const selection = doc.getSelection()
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
          callbacks.current.onSelection(null)
          return
        }
        const range = trimRange(selection.getRangeAt(0))
        const text = range.toString().trim()
        if (!text) return
        callbacks.current.onSelection({
          cfi: view.getCFI(index, range),
          text,
          rect: toWindowRect(firstVisibleRect(range), doc),
          range,
        })
      }
      doc.addEventListener('pointerup', () => setTimeout(reportSelection, 0))
      doc.addEventListener('keyup', (e) => e.shiftKey && reportSelection())
      // Captured, so it runs before foliate's own listener: when a selection is dragged or
      // extended past the page, foliate turns the page so it can go on. Selections stay on the
      // page showing instead (scrolled text scrolls as it's selected, as anywhere else).
      const onSelectionChange = (e: Event) => {
        if (paginatedText()) {
          e.stopImmediatePropagation()
          // Android scrolls a dragged selection handle into view, sliding the next page in. It's
          // put back directly: foliate's scrollToAnchor() would also collapse the selection.
          const area = textAreaOf(doc)
          if (area && pageScroll && !doc.getSelection()?.isCollapsed) {
            if (Math.abs(area.scrollLeft - pageScroll.left) > 1) area.scrollLeft = pageScroll.left
            if (Math.abs(area.scrollTop - pageScroll.top) > 1) area.scrollTop = pageScroll.top
          }
          // Trimming it changes it again, which comes back here.
          if (trimToPage(doc.getSelection(), pageRange)) return
        }
        paintSelection(doc)
        clearTimeout(settleSelection)
        if (doc.getSelection()?.isCollapsed) callbacks.current.onSelection(null)
        // A long press selects a word and the handles adjust it, with no pointerup in the page:
        // report the selection once it settles.
        else if (touch) settleSelection = setTimeout(reportSelection, TOUCH_SELECTION_SETTLE_MS)
      }
      doc.addEventListener('selectionchange', onSelectionChange, true)
      // foliate slides the page under a moving finger, including one still extending a long-press
      // selection. With a selection showing, the page holds still (and snaps back on release).
      doc.addEventListener(
        'touchmove',
        (e) => {
          if (paginatedText() && !doc.getSelection()?.isCollapsed) e.stopPropagation()
        },
        { capture: true, passive: true },
      )
      doc.addEventListener('keydown', (e) => {
        callbacks.current.onActivity()
        callbacks.current.onKeyDown(e)
      })
      let lastPointer = { x: -1, y: -1 }
      const noteAt = (x: number, y: number): NoteHover | null => {
        const overlayer = view.renderer.getContents().find((c) => c.doc === doc)?.overlayer as
          { hitTest: HitTest } | undefined
        const [cfi, range] = overlayer?.hitTest({ x, y }) ?? []
        if (!cfi || !range || !marks.current.get(cfi)?.note) return null
        return { cfi, rect: toWindowRect(firstVisibleRect(range), doc) }
      }
      doc.addEventListener('pointermove', (e) => {
        // WebKit sends synthetic moves when the page scrolls under a still pointer.
        if (e.screenX === lastPointer.x && e.screenY === lastPointer.y) return
        lastPointer = { x: e.screenX, y: e.screenY }
        callbacks.current.onActivity()
        // A moving finger is turning the page or selecting text, not looking for the toolbar (and
        // the slight movement in a tap would show it just before the tap toggles it off again).
        if (e.pointerType === 'touch') return
        callbacks.current.onPointerMove()
        if (e.pointerType === 'mouse') setHoveredNote(noteAt(e.clientX, e.clientY))
      })
      doc.addEventListener('pointerout', (e) => {
        if (!e.relatedTarget) setHoveredNote(null)
      })
      doc.addEventListener('wheel', onWheel, { passive: true })
      // A second press means a double-click (selecting a word), so a tap still waiting is dropped.
      let lastPress = 0
      doc.addEventListener('pointerdown', (e) => {
        lastPress = e.timeStamp
        touch = e.pointerType === 'touch'
        cancelPendingTap()
      })
      doc.addEventListener('click', (e) => {
        callbacks.current.onActivity()
        // The later clicks of a double or triple click select text; they aren't taps.
        if (e.detail > 1) return
        if (e.defaultPrevented || (e.target as Element | null)?.closest?.('a[href]')) return
        if (!doc.getSelection()?.isCollapsed) return
        const { x, y } = toWindowPoint(e.clientX, e.clientY, doc)
        // foliate reports highlight clicks from its own listener, after this one.
        setTimeout(() => {
          if (highlightClicked) {
            highlightClicked = false
            return
          }
          const zone = zoneAt(x, y)
          // Margins turn the page at once. A click on the text waits to see whether it's the start
          // of a double-click, so selecting a word doesn't flash the toolbar or the selection bar.
          // (Touch selects with a long press instead, so taps needn't wait.)
          if (zone !== 'center' || touch) {
            callbacks.current.onTap(zone)
            return
          }
          pendingTap = setTimeout(() => {
            if (lastPress > e.timeStamp || !doc.getSelection()?.isCollapsed) return
            callbacks.current.onTap('center')
          }, DOUBLE_CLICK_MS)
        }, 0)
      })
    }

    view.addEventListener('load', ((e: CustomEvent<{ doc: Document; index: number }>) =>
      attachToPage(e.detail.doc, e.detail.index)) as EventListener)
    view.addEventListener('relocate', ((e: CustomEvent<Location>) => {
      setHoveredNote(null)
      if (view.isFixedLayout) {
        // A new page keeps the zoom (re-fitted, if its size differs) and the column being read,
        // and starts at its top, or at its bottom when going back from the top of the next.
        const r = view.renderer
        const land = landing.current
        landing.current = null
        const left = land?.left ?? r.scrollLeft
        applyZoom(view, callbacks.current.zoom)
        r.scrollTop = land?.at === 'bottom' ? r.scrollHeight : 0
        r.scrollLeft = left
        callbacks.current.onZoomInfo(zoomInfo(view))
      }
      callbacks.current.onRelocate(e.detail, sectionPages(view), lastReason)
    }) as EventListener)
    view.addEventListener('create-overlay', drawMarks)
    view.addEventListener('draw-annotation', ((e: CustomEvent) => {
      const { draw, range, annotation } = e.detail as {
        draw: (f: unknown, o: unknown) => void
        range: Range
        annotation: { color: string; kind?: string }
      }
      // foliate asks the range for its boxes, to draw it now and again after each change of layout.
      Object.assign(range, { getClientRects: () => textRects(range) })
      if (annotation.kind === 'speaking' || annotation.kind === 'found') {
        // A translucent wash rather than a highlighter stroke, whatever the theme.
        draw((rects: DOMRectList) => {
          const g = Overlayer.highlight(rects, { color: annotation.color })
          g.style.opacity = '1'
          g.style.mixBlendMode = 'normal'
          return g
        }, {})
      } else if (annotation.kind === 'note') {
        draw((rects: DOMRectList) => {
          const { dark: darkTheme, pageFilter: filter } = callbacks.current
          return drawNoted(rects, annotation.color, view.isFixedLayout ? !!filter : darkTheme)
        }, {})
      } else {
        draw(Overlayer.highlight, { color: annotation.color })
      }
    }) as EventListener)
    view.addEventListener('show-annotation', ((e: CustomEvent<{ value: string; range: Range }>) => {
      // A passing mark (read-aloud, a search match) isn't a highlight: a click on it is a tap.
      if (!marks.current.has(e.detail.value)) return
      highlightClicked = true
      setHoveredNote(null)
      const { value, range } = e.detail
      const doc = range.startContainer.ownerDocument
      const rect = doc ? toWindowRect(firstVisibleRect(range), doc) : firstVisibleRect(range)
      callbacks.current.onHighlightClick(value, rect)
    }) as EventListener)
    view.addEventListener('external-link', ((
      e: CustomEvent<{ a: HTMLAnchorElement; href_: string }>,
    ) => {
      e.preventDefault()
      callbacks.current.onExternalLink(e.detail.a.href || e.detail.href_)
    }) as EventListener)
    view.addEventListener('link', ((e: CustomEvent<{ a: HTMLAnchorElement; href: string }>) => {
      const { a } = e.detail
      lastLinkRect = toWindowRect(a.getBoundingClientRect(), a.ownerDocument)
      footnotes.handle(view.book, e)?.catch((err) => {
        console.warn('footnote failed', err)
        callbacks.current.onFootnote(null)
      })
      // A footnote shows in a popover; any other link goes there.
      if (!e.defaultPrevented) callbacks.current.onLinkJump()
    }) as EventListener)

    footnotes.addEventListener('before-render', ((e: CustomEvent<{ view: View }>) => {
      const note = e.detail.view
      note.renderer.setAttribute('flow', 'scrolled')
      note.renderer.setAttribute('margin', '0px')
      note.renderer.setAttribute('gap', '8%')
      note.renderer.setStyles?.(initialStyles.current)
      note.addEventListener('external-link', ((ev: CustomEvent<{ a: HTMLAnchorElement }>) => {
        ev.preventDefault()
        callbacks.current.onExternalLink(ev.detail.a.href)
      }) as EventListener)
      // A link in the note (back to the text, say) goes there in the book, not in the popover.
      note.addEventListener('link', ((ev: CustomEvent<{ href: string }>) => {
        ev.preventDefault()
        callbacks.current.onFootnote(null)
        callbacks.current.onLinkJump()
        void view.goTo(ev.detail.href)
      }) as EventListener)
      // Its page only loads once it's in the document, and again if it's moved there later. Until
      // the note is picked out of its chapter ('render'), it doesn't show.
      note.style.cssText = 'display:block;width:100%;height:100%;visibility:hidden'
      callbacks.current.onFootnote({ element: note, rect: lastLinkRect })
    }) as EventListener)
    footnotes.addEventListener('render', ((e: CustomEvent<{ view: View }>) => {
      e.detail.view.style.visibility = ''
    }) as EventListener)

    host.addEventListener('wheel', onWheel, { passive: true })
    host.addEventListener('wheel', onHostWheel, { passive: false })
    host.addEventListener('touchstart', onSwipeStart, { passive: true })
    host.addEventListener('touchend', onHostSwipeEnd)
    host.addEventListener('touchcancel', onSwipeCancel)
    host.addEventListener('pointerdown', onHostPointerDown)
    host.addEventListener('click', onHostClick)
    // Zoomed to a factor of the fit-page size, the pages follow the window's size.
    let refit: ReturnType<typeof setTimeout> | undefined
    const resizes = new ResizeObserver(() => {
      clearTimeout(refit)
      refit = setTimeout(() => {
        if (!ready.current || !view.isFixedLayout) return
        applyZoom(view, callbacks.current.zoom)
        callbacks.current.onZoomInfo(zoomInfo(view))
      }, 150)
    })
    resizes.observe(host)

    // A search match keeps its mark while it's on screen; moving off it (a page turn, a jump)
    // takes the mark away. A new layout (a resize, new text settings) keeps it on screen: foliate
    // re-anchors on it, and in case that lands a page off, it's gone to again.
    let refinding = false
    let lastReason: string | undefined
    const onRendererRelocate = ((e: CustomEvent<{ reason?: string; range?: Range | null }>) => {
      const { reason, range } = e.detail
      lastReason = reason
      pageRange = range ?? null
      const doc = view.renderer.getContents()[0]?.doc
      const area = doc && textAreaOf(doc)
      pageScroll = area ? { left: area.scrollLeft, top: area.scrollTop } : null
      const match = found.current
      if (!match || refinding || reason === 'selection') return
      let onPage = false
      try {
        const start = match.range
        onPage =
          !!start && !!range && range.comparePoint(start.startContainer, start.startOffset) === 0
      } catch {
        // The match is in a section that's no longer showing.
      }
      if (onPage) return
      if (reason !== 'anchor') clearFound()
      // Scrolled text puts the match at the very top, just outside what foliate counts as showing.
      else if (match.range && !callbacks.current.layout.scrolled) {
        refinding = true
        void view.renderer.scrollToAnchor?.(match.range)
        refinding = false
      }
    }) as EventListener

    ;(async () => {
      await view.open(book)
      if (cancelled) return
      if (view.isFixedLayout) {
        overlayPage = overlayFixedPages(view, () => !!callbacks.current.pageFilter)
      }
      // Captured, to run before the view's own listener, which reports the move without its reason.
      view.renderer.addEventListener('relocate', onRendererRelocate, true)
      applyLayout(view, initialLayout.current)
      view.renderer.setStyles?.(initialStyles.current)
      await view.init({
        lastLocation: initialLocation.current,
        showTextStart: !initialLocation.current,
      })
      if (cancelled) return
      ready.current = true
      callbacks.current.onReady({ fixedLayout: view.isFixedLayout })
      if (view.isFixedLayout) {
        applyZoom(view, callbacks.current.zoom)
        callbacks.current.onZoomInfo(zoomInfo(view))
      }
    })().catch((e) => {
      if (!cancelled) callbacks.current.onError(e)
    })

    return () => {
      cancelled = true
      cancelPendingTap()
      clearTimeout(settleSelection)
      host.removeEventListener('wheel', onWheel)
      host.removeEventListener('wheel', onHostWheel)
      host.removeEventListener('touchstart', onSwipeStart)
      host.removeEventListener('touchend', onHostSwipeEnd)
      host.removeEventListener('touchcancel', onSwipeCancel)
      resizes.disconnect()
      clearTimeout(refit)
      host.removeEventListener('pointerdown', onHostPointerDown)
      host.removeEventListener('click', onHostClick)
      view.close()
      view.remove()
      viewRef.current = null
    }
    // `clearFound` reads everything through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, callbacks, initialLayout, initialStyles])

  useEffect(() => {
    const view = viewRef.current
    if (view && ready.current) view.renderer.setStyles?.(styles)
  }, [styles])

  useEffect(() => {
    const view = viewRef.current
    if (view && ready.current) applyLayout(view, layout)
  }, [layout])

  const { zoom, viewLocked } = props
  useEffect(() => {
    const view = viewRef.current
    if (!view || !ready.current || !view.isFixedLayout) return
    const focus = pendingFocus.current ?? undefined
    pendingFocus.current = null
    if (applyZoom(view, zoom, focus)) callbacks.current.onZoomInfo(zoomInfo(view))
  }, [zoom, callbacks])

  // Locked, the view holds its place across: no sideways panning.
  useEffect(() => {
    const view = viewRef.current
    if (view?.isFixedLayout) view.renderer.style.overflowX = viewLocked ? 'hidden' : ''
  }, [viewLocked])

  // The rule that applies it is in global.css: only a stylesheet reaches the pages.
  const { pageFilter } = props
  useEffect(() => {
    const view = viewRef.current
    view?.toggleAttribute('data-page-filter', !!pageFilter)
    view?.style.setProperty('--page-filter', pageFilter ?? 'none')
    if (!view?.isFixedLayout) return
    for (const { overlayer } of view.renderer.getContents()) {
      const marksOnPage = overlayer as { element: SVGElement; redraw(): void } | undefined
      if (!marksOnPage) continue
      blendMarks(marksOnPage.element, !!pageFilter)
      marksOnPage.redraw()
    }
  }, [pageFilter, book])

  // Highlights: draw what's new or changed, remove what's gone.
  useEffect(() => {
    const view = viewRef.current
    const next = new Map(highlights.map((h) => [h.cfi, h]))
    const previous = marks.current
    marks.current = next
    // Before the book is open, pages draw their marks as they load ('create-overlay').
    if (!view || !ready.current) return
    const same = (a?: HighlightMark, b?: HighlightMark) =>
      a?.color === b?.color && a?.note === b?.note
    for (const [cfi, mark] of previous) {
      if (!same(next.get(cfi), mark)) void view.deleteAnnotation({ value: cfi })
    }
    for (const [cfi, mark] of next) {
      if (!same(previous.get(cfi), mark)) void view.addAnnotation(markAnnotation(mark))
    }
  }, [highlights])

  return (
    <div
      ref={container}
      style={
        {
          width: '100%',
          height: '100%',
          // A pinch scales the whole view until the fingers lift; it mustn't spill over the chrome.
          overflow: 'hidden',
          '--overlayer-highlight-opacity': dark ? '0.3' : '1',
          '--overlayer-highlight-blend-mode': dark ? 'normal' : 'multiply',
        } as CSSProperties
      }
    />
  )
}
