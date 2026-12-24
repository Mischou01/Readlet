import { describe, expect, it } from 'vitest'
import { cleanWord, wikipediaPage, wiktionaryPage } from './dictionary'

describe('cleanWord', () => {
  it('drops what comes along with a selection', () => {
    expect(cleanWord(' “Darcy’s” ')).toBe('Darcy')
    expect(cleanWord('don’t,')).toBe('don’t')
  })
})

describe('links', () => {
  it('go to the site in the right language', () => {
    expect(wiktionaryPage('laufen', 'de')).toBe('https://de.wiktionary.org/wiki/laufen')
    expect(wiktionaryPage('run', null)).toBe('https://en.wiktionary.org/wiki/run')
    expect(wikipediaPage('Friedrich Schiller', 'de-AT')).toBe(
      'https://de.wikipedia.org/wiki/Friedrich_Schiller',
    )
    expect(wikipediaPage('Zürich', 'fr')).toBe('https://fr.wikipedia.org/wiki/Z%C3%BCrich')
  })

  it('never let a book’s language choose another site', () => {
    expect(wikipediaPage('Dune', 'evil.example/')).toBe('https://en.wikipedia.org/wiki/Dune')
    expect(wikipediaPage('Dune', 'x')).toBe('https://en.wikipedia.org/wiki/Dune')
  })
})
