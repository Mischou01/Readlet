// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteAction, TtsEvent } from '../lib/ipc'
import type { BookViewHandle } from './BookView'
import { useReadAloud } from './useReadAloud'

// A stand-in for Speech Dispatcher: it records what it's asked to say and lets the test send events.
const tts = vi.hoisted(() => ({
  spoken: [] as string[],
  next: 1,
  emit: null as ((event: TtsEvent) => void) | null,
  remote: null as ((action: RemoteAction) => void) | null,
}))

vi.mock('../lib/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/ipc')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      ttsSpeak: vi.fn(async (ssml: string) => {
        tts.spoken.push(ssml)
        return tts.next++
      }),
      ttsStop: vi.fn(async () => {}),
      ttsVoices: vi.fn(async () => []),
      ttsSession: vi.fn(async () => {}),
    },
    events: {
      ...actual.events,
      onTts: vi.fn(async (handler: (event: TtsEvent) => void) => {
        tts.emit = handler
        return () => {}
      }),
      onTtsRemote: vi.fn(async (handler: (action: RemoteAction) => void) => {
        tts.remote = handler
        return () => {}
      }),
    },
  }
})

const { api } = await import('../lib/ipc')

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
beforeEach(() => {
  tts.spoken = []
  tts.next = 1
  vi.mocked(api.ttsStop).mockClear()
  vi.mocked(api.ttsSession).mockClear()
})

function setUp() {
  const doc = new DOMParser().parseFromString(
    '<html><body><p>One fish. Two fish. Red fish.</p><p>Not this.</p></body></html>',
    'text/html',
  )
  const range = doc.createRange()
  const text = doc.querySelector('p')?.firstChild as Text
  range.setStart(text, 0)
  range.setEnd(text, text.data.length)
  const markSpeaking = vi.fn()
  const handle = { current: { markSpeaking, view: () => null } as unknown as BookViewHandle }
  const onEnded = vi.fn()
  const hook = renderHook(() =>
    useReadAloud({
      handle,
      active: true,
      language: 'en',
      accent: '#336699',
      book: { fingerprint: 'f'.repeat(32), title: 'Walden', chapter: null },
      onEnded,
    }),
  )
  return { hook, range, markSpeaking, onEnded }
}

/** Lets pending promises (the mocked IPC calls) settle. */
const settle = () => act(async () => {})

const send = (event: TtsEvent) => act(async () => tts.emit?.(event))
const press = (action: RemoteAction) => act(() => tts.remote?.(action))

describe('reading a selected passage aloud', () => {
  it('says only the passage, highlights each sentence and stops at its end', async () => {
    const { hook, range, markSpeaking, onEnded } = setUp()
    await settle()
    act(() => hook.result.current.readPassage(range))
    await settle()
    expect(tts.spoken).toHaveLength(1)
    expect(tts.spoken[0]).toContain('Red fish.')
    expect(tts.spoken[0]).not.toContain('Not this')
    expect(hook.result.current.status).toBe('playing')

    await send({ kind: 'mark', message: 1, mark: '1' })
    expect(String(markSpeaking.mock.lastCall?.[0])).toBe('Two fish.')

    await send({ kind: 'end', message: 1 })
    expect(onEnded).toHaveBeenCalledTimes(1)
    expect(hook.result.current.status).toBe('idle')
    expect(tts.spoken).toHaveLength(1)
  })

  it('skips back to the start of the passage and past its end to stop', async () => {
    const { hook, range, onEnded } = setUp()
    await settle()
    act(() => hook.result.current.readPassage(range))
    await settle()
    await send({ kind: 'mark', message: 1, mark: '0' })
    act(() => hook.result.current.next())
    await settle()
    expect(tts.spoken[1]).toMatch(/^<speak[^>]*><mark name="1"\/>Two fish\./)
    act(() => hook.result.current.previous())
    await settle()
    expect(tts.spoken[2]).toContain('One fish.')
    await send({ kind: 'mark', message: 3, mark: '2' })
    act(() => hook.result.current.next())
    await settle()
    expect(onEnded).toHaveBeenCalledTimes(1)
    expect(tts.spoken).toHaveLength(3)
  })
})

describe('reading a book of pages aloud', () => {
  /** Pages of one paragraph each; the chapter ends after the second. */
  function setUpPages(pages: string[]) {
    let page = 0
    let read = false
    const handle = {
      current: {
        markSpeaking: vi.fn(),
        view: () => null,
        speakFrom: async () => ((read = true), pages[page]),
        spokenText: async () => ({
          start: () => ((read = true), pages[page]),
          next: () => (read ? undefined : pages[page]),
        }),
        nextSpokenSection: async () => {
          if (page + 1 >= pages.length) return false
          page += 1
          read = false
          return true
        },
        endsChapter: () => page === 1,
      } as unknown as BookViewHandle,
    }
    const onEnded = vi.fn()
    const book = { fingerprint: 'f'.repeat(32), title: 'Walden', chapter: null }
    const hook = renderHook(() =>
      useReadAloud({ handle, active: true, language: 'en', accent: '#336699', book, onEnded }),
    )
    return { hook, onEnded }
  }
  const pages = ['<speak>One</speak>', '<speak>Two</speak>', '<speak>Three</speak>']

  it('goes on from page to page until the end of the book', async () => {
    const { hook, onEnded } = setUpPages(pages)
    await settle()
    act(() => hook.result.current.toggle())
    await settle()
    for (const message of [1, 2, 3]) {
      expect(tts.spoken).toEqual(pages.slice(0, message))
      await send({ kind: 'end', message })
      await settle()
    }
    expect(onEnded).toHaveBeenCalledTimes(1)
  })

  it('stops at the end of the chapter rather than of the page', async () => {
    const { hook, onEnded } = setUpPages(pages)
    await settle()
    act(() => hook.result.current.setSleep('chapter'))
    act(() => hook.result.current.toggle())
    await settle()
    await send({ kind: 'end', message: 1 })
    await settle()
    expect(onEnded).not.toHaveBeenCalled()
    await send({ kind: 'end', message: 2 })
    await settle()
    expect(tts.spoken).toEqual(pages.slice(0, 2))
    expect(onEnded).toHaveBeenCalledTimes(1)
  })
})

describe('pausing', () => {
  it('stops speaking at once and picks up at the sentence it was on', async () => {
    const { hook, range, onEnded } = setUp()
    await settle()
    act(() => hook.result.current.readPassage(range))
    await settle()
    await send({ kind: 'mark', message: 1, mark: '1' })

    act(() => hook.result.current.toggle())
    await settle()
    expect(hook.result.current.status).toBe('paused')
    expect(api.ttsStop).toHaveBeenCalledTimes(1)
    // What Speech Dispatcher reports about the cancelled message changes nothing.
    await send({ kind: 'end', message: 1 })
    expect(onEnded).not.toHaveBeenCalled()
    expect(hook.result.current.status).toBe('paused')

    act(() => hook.result.current.toggle())
    await settle()
    expect(hook.result.current.status).toBe('playing')
    expect(tts.spoken).toHaveLength(2)
    expect(tts.spoken[1]).toContain('Two fish.')
    expect(tts.spoken[1]).not.toContain('One fish.')
  })

  it('keeps quiet when paused before Speech Dispatcher has taken the passage', async () => {
    const { hook, range, onEnded } = setUp()
    await settle()
    act(() => {
      hook.result.current.readPassage(range)
    })
    act(() => hook.result.current.toggle())
    await settle()
    expect(hook.result.current.status).toBe('paused')
    // Once for the pause, once more for the message that arrived after it.
    expect(api.ttsStop).toHaveBeenCalledTimes(2)
    await send({ kind: 'end', message: 1 })
    expect(onEnded).not.toHaveBeenCalled()
  })
})

describe('following along', () => {
  it('marks the first sentence even when it starts before the message id is known', async () => {
    const { hook, range, markSpeaking } = setUp()
    await settle()
    let taken: (id: number) => void = () => {}
    vi.mocked(api.ttsSpeak).mockImplementationOnce(() => new Promise((r) => (taken = r)))
    act(() => hook.result.current.readPassage(range))
    await send({ kind: 'mark', message: 7, mark: '0' })
    expect(markSpeaking).not.toHaveBeenCalled()
    await act(async () => taken(7))
    expect(String(markSpeaking.mock.lastCall?.[0])).toBe('One fish.')
  })

  it('starts the sentence again at a new speed, once the speed holds still', async () => {
    vi.useFakeTimers()
    const { hook, range, markSpeaking } = setUp()
    await settle()
    act(() => hook.result.current.readPassage(range))
    await send({ kind: 'mark', message: 1, mark: '1' })
    act(() => hook.result.current.setSpeed(1.25))
    act(() => hook.result.current.setSpeed(1.5))
    await act(() => vi.advanceTimersByTimeAsync(300))
    expect(tts.spoken).toHaveLength(2)
    expect(tts.spoken[1]).toMatch(/^<speak[^>]*><mark name="1"\/>Two fish\./)
    expect(vi.mocked(api.ttsSpeak).mock.lastCall?.[1]).toBe(1.5)

    // Again before the sentence is reported: still from the same one.
    act(() => hook.result.current.setSpeed(2))
    await act(() => vi.advanceTimersByTimeAsync(300))
    expect(tts.spoken[2]).toBe(tts.spoken[1])
    // What's left of the message that was replaced changes nothing.
    markSpeaking.mockClear()
    await send({ kind: 'mark', message: 2, mark: '2' })
    expect(markSpeaking).not.toHaveBeenCalled()
    await send({ kind: 'mark', message: 3, mark: '2' })
    expect(String(markSpeaking.mock.lastCall?.[0])).toBe('Red fish.')
  })
})

describe('the sleep timer', () => {
  it('stops at its time, and is off the next time', async () => {
    vi.useFakeTimers()
    const { hook, range, onEnded } = setUp()
    await settle()
    act(() => hook.result.current.readPassage(range))
    await settle()
    act(() => hook.result.current.setSleep(25))
    await act(() => vi.advanceTimersByTimeAsync(24 * 60_000))
    expect(onEnded).not.toHaveBeenCalled()
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(onEnded).toHaveBeenCalledTimes(1)
    expect(hook.result.current.sleep).toBe('off')
  })
})

describe('media controls outside the app', () => {
  it('shows what is being read, and answers the lock screen and headset buttons', async () => {
    const { hook, range, onEnded } = setUp()
    await settle()
    act(() => hook.result.current.readPassage(range))
    await settle()
    expect(api.ttsSession).toHaveBeenLastCalledWith({
      title: 'Walden',
      chapter: null,
      fingerprint: 'f'.repeat(32),
      playing: true,
    })
    await send({ kind: 'mark', message: 1, mark: '1' })

    press('pause')
    await settle()
    expect(hook.result.current.status).toBe('paused')
    expect(vi.mocked(api.ttsSession).mock.lastCall?.[0]).toMatchObject({ playing: false })

    press('play')
    await settle()
    expect(hook.result.current.status).toBe('playing')
    expect(tts.spoken.at(-1)).toContain('Two fish.')

    press('stop')
    await settle()
    expect(onEnded).toHaveBeenCalledTimes(1)
    expect(api.ttsSession).toHaveBeenLastCalledWith(null)
  })
})

describe('engine errors', () => {
  it('stop reading and say why', async () => {
    const { hook, range } = setUp()
    await settle()
    act(() => hook.result.current.readPassage(range))
    await settle()
    await send({ kind: 'error', message: 1, error: 'This voice needs an internet connection.' })
    await settle()
    expect(hook.result.current.status).toBe('error')
    expect(hook.result.current.error).toBe('This voice needs an internet connection.')
    expect(api.ttsStop).toHaveBeenCalled()
  })
})
