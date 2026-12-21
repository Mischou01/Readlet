// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { extractMetadata } from './foliate'
import type { Book } from './foliate'

const titleOf = (title: string) =>
  extractMetadata({ metadata: { title } } as Book, { path: 'Walden.pdf', format: 'pdf' }).title

it('prefers the file name over the name of the file a PDF was made from', () => {
  expect(titleOf('042-148105_ch01_6P.indd')).toBe('Walden')
  expect(titleOf('Walden; or, Life in the Woods')).toBe('Walden; or, Life in the Woods')
})
