// @vitest-environment jsdom
// To check the places against the real thing.
// eslint-disable-next-line no-restricted-imports
import { fromRange, parse, toRange } from 'foliate-js/epubcfi.js'
import { describe, expect, it } from 'vitest'
import { pdfTextDocument, trimRange } from './pdfText'

const items = [
  { str: 'The quick', hasEOL: true },
  { str: 'brown ', hasEOL: false },
  { str: '', hasEOL: true },
  { str: 'fox exam-', hasEOL: true },
  { str: 'ple.', hasEOL: false },
]

/** What pdf.js's text layer makes of the same page. */
const drawn = () =>
  new DOMParser().parseFromString(
    `<!DOCTYPE html><html><meta charset="utf-8"><style></style>
     <div id="canvas"><canvas></canvas></div>
     <div class="textLayer"><span>The quick</span><br><span>brown </span><br><span>fox exam-</span><br><span>ple.</span><div class="endOfContent"></div></div></html>`,
    'text/html',
  )

describe('a PDF page’s text', () => {
  it('keeps words apart across lines, except a hyphenated one', () => {
    expect(pdfTextDocument(items, 'en').body.textContent?.replace(/ +/g, ' ')).toBe(
      'The quick brown fox exam-ple.',
    )
  })

  it('gives places that are found on the drawn page', () => {
    const doc = pdfTextDocument(items, 'en')
    const spans = doc.querySelectorAll('span')
    const range = doc.createRange()
    range.setStart(spans[0]!.firstChild!, 4)
    // Past the end of the drawn run: the space was added.
    range.setEnd(spans[1]!.firstChild!, (spans[1]!.firstChild as Text).length)
    const found = toRange(drawn(), parse(fromRange(trimRange(range))))
    expect(found.toString()).toBe('quickbrown')
  })
})
