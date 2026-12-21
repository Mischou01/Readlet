// A PDF page's text as a document of its own, for searching it and reading it aloud without
// drawing it. Pure, covered by pdfText.test.ts.

export interface PdfTextItem {
  str?: string
  hasEOL?: boolean
}

/** A line that breaks inside a word: "exam-". */
const BROKEN_WORD = /\p{L}-$/u

/**
 * Lays out the text as pdf.js's text layer does (a span per run, a break per line), so a CFI made
 * here finds the same words on the drawn page. CFIs count elements whatever their names, which
 * leaves room for two changes: runs that end a line get a space, or words would run together
 * across lines, and the breaks are `<wbr>`, since read-aloud pauses at a `<br>`.
 */
export function pdfTextDocument(items: readonly PdfTextItem[], language: string): Document {
  const doc = document.implementation.createHTMLDocument()
  doc.documentElement.lang = language
  const canvas = doc.createElement('div')
  canvas.id = 'canvas'
  const layer = doc.createElement('div')
  layer.className = 'textLayer'
  doc.body.append(canvas, layer)
  for (const { str, hasEOL } of items) {
    if (str) {
      const span = doc.createElement('span')
      span.textContent = str
      layer.append(span)
    }
    if (hasEOL) {
      const run = layer.lastElementChild?.firstChild
      if (run instanceof Text && !BROKEN_WORD.test(run.data)) run.appendData(' ')
      layer.append(doc.createElement('wbr'))
    }
  }
  return doc
}

/** `range` without the spaces at its ends: the drawn page doesn't have the added ones. */
export function trimRange(range: Range): Range {
  const trimmed = range.cloneRange()
  const { startContainer: start, endContainer: end } = trimmed
  if (end instanceof Text) {
    const from = end === start ? trimmed.startOffset : 0
    const kept = end.data.slice(from, trimmed.endOffset).trimEnd().length
    trimmed.setEnd(end, from + kept)
  }
  return trimmed
}
