// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { LibraryBook } from '../library/model'
import { findPassages, isSameBook, otherCopy } from './editions'

const section = (html: string) => ({
  createDocument: async () => new DOMParser().parseFromString(html, 'text/html'),
})

describe('the same book', () => {
  const dune = { title: 'Dune', authors: ['Frank Herbert'] }
  it('is told by its title and an author, however they are written', () => {
    expect(isSameBook(dune, { title: 'DUNE: 50th Edition', authors: ['Herbert, Frank'] })).toBe(
      true,
    )
    expect(isSameBook(dune, { title: 'Dune Messiah', authors: ['Frank Herbert'] })).toBe(false)
    expect(isSameBook(dune, { title: 'Dune', authors: ['Someone Else'] })).toBe(false)
    expect(isSameBook(dune, { title: 'Dune', authors: [] })).toBe(false)
  })
})

describe('another copy with highlights', () => {
  const copy = (fingerprint: string, texts: string[], deleted = false) =>
    ({
      fingerprint,
      title: 'Dune',
      authors: ['Frank Herbert'],
      record: {
        annotations: texts.map((text, i) => ({ id: `${i}`, kind: 'highlight', text, deleted })),
      },
    }) as unknown as LibraryBook

  it('is the one with the most, until this copy has its own', () => {
    const others = [copy('a', ['fear is']), copy('b', ['fear is', 'the mind-killer'])]
    expect(otherCopy(copy('new', []), others)?.fingerprint).toBe('b')
    expect(otherCopy(copy('new', ['gone'], true), others)).toBeNull()
    expect(otherCopy(copy('new', []), [copy('new', ['fear is'])])).toBeNull()
  })
})

describe('finding passages in another edition', () => {
  const at = (id: string, text: string, fraction = 0) => ({ id, text, fraction })

  it('looks past spacing, quotes and dashes, and across elements', async () => {
    const book = [
      section('<p>First.</p>'),
      section('<p>He said, “I <em>must</em> not\nfear”—once.</p>'),
    ]
    const found = await findPassages([at('h', `"I must not fear" - once`)], book, [0, 0.5, 1])
    expect(found.get('h')?.index).toBe(1)
    expect(found.get('h')?.range.toString()).toBe('“I must not\nfear”—once')
  })

  it('takes the nearest of several, and leaves out what is not there', async () => {
    const book = ['one', 'two', 'three'].map((n) => section(`<p>So it goes. ${n}</p>`))
    const found = await findPassages(
      [at('h', 'So it goes.', 0.65), at('x', 'Not in this book')],
      book,
      [0, 0.33, 0.66, 1],
    )
    expect(found.get('h')?.index).toBe(2)
    expect(found.has('x')).toBe(false)
  })

  it('finds a long passage that was corrected in the middle', async () => {
    const long = (word: string) =>
      `It was the best of times, it was the worst of times, it was the ${word} of wisdom, it was the age of foolishness`
    const found = await findPassages(
      [at('h', long('agge'))],
      [section(`<p>${long('age')}.</p>`)],
      [0, 1],
    )
    expect(found.get('h')?.range.toString()).toBe(long('age'))
  })
})
