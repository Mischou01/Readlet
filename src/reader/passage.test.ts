// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { joinLines, passageFromRange, textRects } from './passage'
import { markNames, ssmlFromMark } from './ssml'

function page(html: string): Document {
  return new DOMParser().parseFromString(`<html><body>${html}</body></html>`, 'text/html')
}

/** A range from `from` (an occurrence of that text) to the end of `to`. */
function select(doc: Document, from: string, to: string): Range {
  const find = (needle: string) => {
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = (n as Text).data.indexOf(needle)
      if (i >= 0) return [n, i] as const
    }
    throw new Error(`no “${needle}”`)
  }
  const [startNode, startOffset] = find(from)
  const [endNode, endOffset] = find(to)
  const range = doc.createRange()
  range.setStart(startNode, startOffset)
  range.setEnd(endNode, endOffset + to.length)
  return range
}

describe('textRects', () => {
  it('asks for the boxes of the text, not of the paragraphs around it', () => {
    // jsdom has no layout: each range's text stands in for its boxes.
    const boxes = vi.fn(function (this: Range) {
      return [this.toString()]
    })
    Object.assign(Range.prototype, { getClientRects: boxes })
    const doc = page('<p>One fish.</p><p>Two <em>fish</em>.</p><p>Red fish.</p>')
    expect(textRects(select(doc, 'fish.', 'Red'))).toEqual(['fish.', 'Two ', 'fish', '.', 'Red'])
  })
})

describe('joinLines', () => {
  it('turns source line breaks into spaces, leaving ranges and preformatted text alone', () => {
    const doc = page('<p>He gave some\nback-talk\nto <em>two\nducks</em>.</p><pre>a\nb</pre>')
    const marked = select(doc, 'back-talk', 'two')
    joinLines(doc.body)
    expect(doc.body.textContent).toBe('He gave some back-talk to two ducks.a\nb')
    expect(marked.toString()).toBe('back-talk to two')
  })
})

describe('passageFromRange', () => {
  it('keeps a sentence whole where the book’s source breaks the line', () => {
    const doc = page('<p>He gave some\nback-talk to two\nducks. Then home.</p>')
    const passage = passageFromRange(select(doc, 'He', 'home.'), 'en')
    expect([...(passage?.sentences.values() ?? [])].map((r) => r.toString())).toEqual([
      'He gave some\nback-talk to two\nducks.',
      'Then home.',
    ])
  })

  it('says exactly the selection, from mid-sentence, with a mark before each sentence', () => {
    const doc = page('<p>It was dark. The <em>storm</em> came in fast. Nobody slept.</p>')
    const passage = passageFromRange(select(doc, 'storm', 'fast.'), 'en')
    expect(passage?.ssml).toBe(
      '<speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en">' +
        '<mark name="0"/>storm came in fast.</speak>',
    )
    expect(passage?.sentences.get('0')?.toString()).toBe('storm came in fast.')
  })

  it('splits sentences across paragraphs and maps each back to the book', () => {
    const doc = page('<p>One fish. Two fish.</p><p>Red fish & blue fish.</p><p>Not this.</p>')
    const passage = passageFromRange(select(doc, 'Two', 'blue fish.'), 'en')
    expect(passage && markNames(passage.ssml)).toEqual(['0', '1'])
    expect([...(passage?.sentences.values() ?? [])].map((r) => r.toString())).toEqual([
      'Two fish.',
      'Red fish & blue fish.',
    ])
    expect(passage?.ssml).toContain('Red fish &amp; blue fish.')
    expect(passage?.ssml).not.toContain('Not this')
    // Pausing and skipping work on it like on a paragraph from tts.js.
    expect(passage && ssmlFromMark(passage.ssml, '1')).toContain('Red fish')
    expect(passage && ssmlFromMark(passage.ssml, '1')).not.toContain('Two fish')
  })

  it('has nothing to say for a blank selection', () => {
    const doc = page('<p>Words</p><p>   </p>')
    const range = doc.createRange()
    range.selectNodeContents(doc.body.lastChild as Node)
    expect(passageFromRange(range, null)).toBeNull()
  })
})
