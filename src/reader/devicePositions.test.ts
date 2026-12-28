// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { DevicePosition } from '../lib/types'
import { distance, pickedUpFrom, placeOf, positionKey, readOnElsewhere } from './devicePositions'

const at = (name: string, own: boolean, fraction: number, updatedAt: number): DevicePosition => ({
  device: { id: name.toLowerCase(), name },
  own,
  progress: { cfi: `epubcfi(/6/${Math.round(fraction * 100)})`, fraction, updatedAt },
})

describe('opening a book another device read on in', () => {
  it('says where it picked up, with the way back', () => {
    const phone = at('Phone', false, 0.47, 20)
    const laptop = at('Laptop', true, 0.41, 10)
    expect(pickedUpFrom([phone, laptop])).toEqual({ from: phone, back: laptop.progress })
  })

  it('says nothing when this device was last, or the places match', () => {
    expect(pickedUpFrom([at('Laptop', true, 0.5, 20), at('Phone', false, 0.6, 10)])).toBeNull()
    expect(pickedUpFrom([at('Phone', false, 0.501, 20), at('Laptop', true, 0.5, 10)])).toBeNull()
    expect(pickedUpFrom([])).toBeNull()
  })

  it('says nothing when a laptop’s page shows the phone’s, though it ends further on', () => {
    const phone = at('Phone', false, 0.47, 20)
    const laptop = at('Laptop', true, 0.481, 10)
    phone.progress.cfi = 'epubcfi(/6/4!/4,/10/1:20,/14/1:5)'
    laptop.progress.cfi = 'epubcfi(/6/4!/4,/8/1:0,/30/1:9)'
    expect(pickedUpFrom([phone, laptop])).toBeNull()
    const now = { ...laptop.progress, movedAt: 0, openedAt: 15, savedAt: 10 }
    expect(readOnElsewhere([phone, laptop], now, new Set())).toBeNull()
    // The next page on starts exactly where the laptop's ends.
    phone.progress.cfi = 'epubcfi(/6/4!/4,/30/1:9,/34/1:5)'
    phone.progress.fraction = 0.486
    expect(readOnElsewhere([phone, laptop], now, new Set())?.device.name).toBe('Phone')
  })

  it('has no way back for a book never read here', () => {
    expect(pickedUpFrom([at('Phone', false, 0.3, 5)])?.back).toBeNull()
  })
})

describe('another device reading on while the book is open', () => {
  const positions = [at('Phone', false, 0.53, 50), at('Laptop', true, 0.47, 30)]
  const opened = { openedAt: 35, savedAt: 30 }

  it('tells once about a place read after the last page turn here', () => {
    const now = { fraction: 0.47, movedAt: 40, ...opened }
    const other = readOnElsewhere(positions, now, new Set())
    expect(other?.device.name).toBe('Phone')
    expect(readOnElsewhere(positions, now, new Set([positionKey(other!)]))).toBeNull()
  })

  it('stays quiet about older places and the same place', () => {
    expect(
      readOnElsewhere(positions, { fraction: 0.47, movedAt: 60, ...opened }, new Set()),
    ).toBeNull()
    expect(
      readOnElsewhere(positions, { fraction: 0.531, movedAt: 40, ...opened }, new Set()),
    ).toBeNull()
  })

  it('tells about a place read before the book opened here that only arrives now', () => {
    const late = { fraction: 0.47, openedAt: 60, savedAt: 30 }
    expect(readOnElsewhere(positions, { ...late, movedAt: 0 }, new Set())).not.toBeNull()
    expect(readOnElsewhere(positions, { ...late, movedAt: 70 }, new Set())).not.toBeNull()
    // Older than where the book opened: not news, however late.
    const older = { ...late, savedAt: 55, movedAt: 0 }
    expect(readOnElsewhere(positions, older, new Set())).toBeNull()
  })

  it('describes the place and the distance', () => {
    expect(placeOf({ cfi: '', fraction: 0.47, label: 'Chapter 9', updatedAt: 0 })).toBe(
      'Chapter 9 · 47%',
    )
    expect(distance(0.41, 0.47)).toBe('6% ahead')
    expect(distance(0.47, 0.45)).toBe('2% behind')
  })
})
