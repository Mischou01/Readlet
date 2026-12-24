// Builds Readlet's dictionary files (docs/DICTIONARIES.md has the sources and how to run it).
//
//   bun tools/dictionaries/build.ts wordnet <folder of the WordNet JSON release> <version> <out>
//   bun tools/dictionaries/build.ts wiktionary <en|de> <extract.jsonl[.gz]> <date> <out>
//
// A file is "RLDICT1\n", the header's length (u32, little-endian), the header (JSON), then blocks.
// Each block is a brotli-compressed JSON array of `Row`s, sorted by key across the whole file; the
// header has every block's first key, so a lookup unpacks only the block its word is in. The
// reader is src-tauri/src/dictionary/file.rs, whose `fold` must match the one here.

import { createReadStream, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { brotliCompress, constants, createGunzip } from 'node:zlib'

interface Entry {
  /** The word as it's written. */
  w: string
  /** Part of speech, in the dictionary's language. */
  p: string
  /** What it means. */
  d: string[]
}

interface Row {
  k: string
  e?: Entry[]
  /** Words this is a form of: [as written, the word to look up, which parts of speech]. */
  f?: [string, string, string[]][]
}

/** An entry, with a part of speech that's the same for every form of a word ("noun"). */
interface Draft extends Entry {
  kind: string
}

interface Lemma {
  word: string
  /** The kind of word it's a form of, if that's known. */
  kind: string
  /** Only another spelling, which a word with its own entry doesn't need: "don't" was also
   *  "done it" once. */
  spelling: boolean
}

interface Meta {
  id: string
  name: string
  language: string
  version: string
  license: string
  source: string
}

const BLOCK_BYTES = 128 * 1024
/** Enough for any reader; "set" and "run" have over a hundred. */
const MAX_DEFINITIONS = 24

/** The key a word is filed under: case, ß/ss and apostrophe style don't matter. */
function fold(word: string): string {
  return word
    .normalize('NFC')
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .replaceAll('’', "'")
    .replaceAll('\u00ad', '')
    .trim()
}

class Dictionary {
  private entries = new Map<string, Draft[]>()
  private forms = new Map<string, Map<string, Lemma[]>>()

  add(word: string, partOfSpeech: string, kind: string, definitions: string[]) {
    const key = fold(word)
    if (!key || !definitions.length) return
    const list = this.entries.get(key) ?? []
    if (!list.length) this.entries.set(key, list)
    const same = list.find((e) => e.w === word && e.p === partOfSpeech)
    if (same) same.d.push(...definitions.filter((d) => !same.d.includes(d)))
    else list.push({ w: word, p: partOfSpeech, d: [...new Set(definitions)], kind })
  }

  addForm(form: string, of: string, kind: string, spelling = false) {
    const key = fold(form)
    if (!key || form === of) return
    let byForm = this.forms.get(key)
    if (!byForm) this.forms.set(key, (byForm = new Map()))
    const lemmas = byForm.get(form) ?? []
    if (!lemmas.length) byForm.set(form, lemmas)
    if (!lemmas.some((l) => l.word === of && l.kind === kind && l.spelling === spelling)) {
      lemmas.push({ word: of, kind, spelling })
    }
  }

  private entriesFor(word: string): Draft[] {
    return this.entries.get(fold(word))?.filter((e) => e.w === word) ?? []
  }

  /** The words with an entry that `word` leads to: a form of a form counts ("colours", "colour",
   *  "color"). */
  private resolve(word: string, depth = 0): string[] {
    if (this.entriesFor(word).length) return [word]
    if (depth === 3) return []
    const next = this.forms.get(fold(word))?.get(word) ?? []
    return next.flatMap((l) => this.resolve(l.word, depth + 1))
  }

  /** What `form` leads to: "went" to "go" as a verb, but not as a noun. */
  private links(form: string, lemmas: Lemma[]): [string, string, string[]][] {
    const found = new Map<string, Set<string>>()
    const own = this.entriesFor(form).length > 0
    for (const { word, kind, spelling } of lemmas) {
      if (spelling && own) continue
      for (const target of this.resolve(word)) {
        if (target === form) continue
        const entries = this.entriesFor(target)
        const alike = entries.filter((e) => e.kind === kind)
        const parts = found.get(target) ?? new Set()
        for (const e of alike.length ? alike : entries) parts.add(e.p)
        found.set(target, parts)
      }
    }
    return [...found].map(([word, parts]) => [form, word, [...parts]])
  }

  async write(path: string, meta: Meta) {
    const keys = [...new Set([...this.entries.keys(), ...this.forms.keys()])]
    // By code point, as Rust compares strings.
    const sorted = keys.map((k) => ({ k, b: Buffer.from(k) })).sort((a, b) => a.b.compare(b.b))
    const firstKeys: string[] = []
    // They compress on several cores at once.
    const packing: Promise<Buffer>[] = []
    let rows: string[] = []
    let size = 0
    let first = ''
    const flush = () => {
      if (!rows.length) return
      const text = Buffer.from(`[${rows.join(',')}]`)
      const packed = promisify(brotliCompress)(text, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: 11,
          [constants.BROTLI_PARAM_LGWIN]: 22,
          [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
          [constants.BROTLI_PARAM_SIZE_HINT]: text.length,
        },
      })
      firstKeys.push(first)
      packing.push(packed)
      rows = []
      size = 0
    }
    let words = 0
    let forms = 0
    for (const { k } of sorted) {
      const row: Row = { k }
      const entries = this.entries.get(k)
      if (entries) {
        words += new Set(entries.map((e) => e.w)).size
        row.e = entries.map(({ w, p, d }) => ({ w, p, d: d.slice(0, MAX_DEFINITIONS) }))
      }
      const links = [...(this.forms.get(k) ?? [])].flatMap(([form, lemmas]) =>
        this.links(form, lemmas),
      )
      if (links.length) {
        forms += links.length
        row.f = links
      }
      if (!row.e && !row.f) continue
      const json = JSON.stringify(row)
      if (!rows.length) first = k
      rows.push(json)
      size += Buffer.byteLength(json)
      if (size >= BLOCK_BYTES) flush()
    }
    flush()
    const blocks = await Promise.all(packing)
    const index = blocks.map((b, i) => [firstKeys[i], b.length])
    const header = Buffer.from(JSON.stringify({ ...meta, words, blocks: index }))
    const length = Buffer.alloc(4)
    length.writeUInt32LE(header.length)
    const file = Buffer.concat([Buffer.from('RLDICT1\n'), length, header, ...blocks])
    writeFileSync(path, file)
    console.log(`${path}: ${words} words, ${forms} forms, ${file.length} bytes`)
  }
}

// --- WordNet

interface Synset {
  definition: string[]
}

type WordNetEntries = Record<
  string,
  Record<string, { form?: string[]; sense: { synset: string }[] }>
>

const WORDNET_POS: Record<string, string> = {
  n: 'Noun',
  v: 'Verb',
  a: 'Adjective',
  s: 'Adjective',
  r: 'Adverb',
}

/** The regular inflections, which WordNet leaves out. Some made-up ones ("goed") do no harm: they
 *  only matter if someone looks them up. */
function regularForms(word: string, pos: string): string[] {
  if (!/^[a-z]{2,}$/.test(word)) return []
  const y = /[^aeiou]y$/.test(word)
  const stem = word.slice(0, -1)
  const s = y ? `${stem}ies` : /(s|x|z|ch|sh|[^aeiou]o)$/.test(word) ? `${word}es` : `${word}s`
  // "stop" → "stopped", "visit" → "visited": both are filed.
  const doubled = /[^aeiou][aeiou][^aeiouwxy]$/.test(word) ? [word + word.at(-1)] : []
  const stems = [word, ...doubled]
  if (pos === 'n') return word.length > 2 ? [s] : []
  if (pos === 'v') {
    const ed = word.endsWith('e') ? [`${word}d`] : y ? [`${stem}ied`] : stems.map((w) => `${w}ed`)
    const ing = /[^eoy]e$/.test(word)
      ? [`${stem}ing`]
      : word.endsWith('ie')
        ? [`${word.slice(0, -2)}ying`]
        : stems.map((w) => `${w}ing`)
    return [s, ...ed, ...ing]
  }
  if ((pos === 'a' || pos === 's') && word.length <= 8) {
    if (word.endsWith('e')) return [`${word}r`, `${word}st`]
    if (y) return [`${stem}ier`, `${stem}iest`]
    return stems.flatMap((w) => [`${w}er`, `${w}est`])
  }
  return []
}

async function wordNet(folder: string, version: string, out: string) {
  const read = (name: string): unknown => JSON.parse(readFileSync(join(folder, name), 'utf8'))
  const files = readdirSync(folder).filter((f) => f.endsWith('.json'))
  const synsets = new Map<string, Synset>()
  for (const f of files.filter((f) => /^(noun|verb|adj|adv)\./.test(f))) {
    for (const [id, synset] of Object.entries(read(f) as Record<string, Synset>)) {
      synsets.set(id, synset)
    }
  }
  const dictionary = new Dictionary()
  for (const f of files.filter((f) => f.startsWith('entries-'))) {
    for (const [word, byPos] of Object.entries(read(f) as WordNetEntries)) {
      // The part of speech with the most meanings first: "go" is mostly a verb.
      const parts = Object.entries(byPos).sort(([, a], [, b]) => b.sense.length - a.sense.length)
      for (const [key, entry] of parts) {
        // "n-1" and "n-2" are words that are only spelled alike.
        const pos = key[0] ?? ''
        const definitions = entry.sense.map((s) => synsets.get(s.synset)?.definition[0] ?? '')
        const label = WORDNET_POS[pos] ?? ''
        dictionary.add(word, label, label, definitions.filter(Boolean))
        for (const form of [...(entry.form ?? []), ...regularForms(word, pos)]) {
          dictionary.addForm(form, word, label)
        }
      }
    }
  }
  await dictionary.write(out, {
    id: 'en-wordnet',
    name: 'Open English WordNet',
    language: 'en',
    version,
    license: 'CC BY 4.0',
    source: 'https://en-word.net/',
  })
}

// --- Wiktionary, as extracted by wiktextract (https://kaikki.org)

interface WiktionarySense {
  glosses?: string[]
  tags?: string[]
  raw_tags?: string[]
  topics?: string[]
  form_of?: { word: string }[]
  alt_of?: { word: string }[]
}

interface WiktionaryPage {
  word?: string
  lang_code?: string
  pos?: string
  pos_title?: string
  senses?: WiktionarySense[]
  forms?: { form: string; tags?: string[] }[]
}

const ENGLISH_POS: Record<string, string> = {
  noun: 'Noun',
  verb: 'Verb',
  adj: 'Adjective',
  adv: 'Adverb',
  name: 'Name',
  prep: 'Preposition',
  prep_phrase: 'Phrase',
  phrase: 'Phrase',
  proverb: 'Proverb',
  pron: 'Pronoun',
  det: 'Determiner',
  article: 'Article',
  conj: 'Conjunction',
  intj: 'Interjection',
  num: 'Number',
  particle: 'Particle',
  prefix: 'Prefix',
  suffix: 'Suffix',
  contraction: 'Contraction',
  abbrev: 'Abbreviation',
}

/** How a word is used, where knowing that matters to a reader. */
const LABELS: Record<string, Record<string, string>> = {
  en: Object.fromEntries(
    [
      ...[
        'archaic',
        'colloquial',
        'dated',
        'derogatory',
        'dialectal',
        'euphemistic',
        'figuratively',
      ],
      ...['formal', 'historical', 'humorous', 'informal', 'ironic', 'literary', 'obsolete'],
      ...['offensive', 'poetic', 'rare', 'slang', 'vulgar'],
    ].map((t) => [t, t]),
  ),
  de: {
    archaic: 'veraltet',
    obsolete: 'veraltet',
    outdated: 'veraltet',
    dated: 'veraltend',
    colloquial: 'umgangssprachlich',
    derogatory: 'abwertend',
    figurative: 'übertragen',
    figuratively: 'übertragen',
    literary: 'gehoben',
    historical: 'historisch',
    humorous: 'scherzhaft',
    regional: 'landschaftlich',
    rare: 'selten',
    slang: 'salopp',
    vulgar: 'derb',
    Austrian: 'österreichisch',
    'Austrian German': 'österreichisch',
    'Swiss Standard German': 'schweizerisch',
    'South German': 'süddeutsch',
    'North German': 'norddeutsch',
  },
}

const clean = (text: string) => text.replace(/\s+/g, ' ').trim()

/** Every part of `gloss` that names the word it's only a spelling of. */
const SPELLING_OF = /\b(?:spelling|form) of ([\p{L}'’-]+)\.?$/u

function describe(sense: WiktionarySense, language: string): string {
  // Nested meanings come as a path: the last one is this sense.
  const gloss = clean(sense.glosses?.at(-1) ?? '')
  if (!gloss) return ''
  const labels = LABELS[language] ?? {}
  const own = (sense.tags ?? []).flatMap((t) => labels[t] ?? [])
  // German Wiktionary's own notes say what a meaning applies to ("von Flüssigkeiten").
  const notes =
    language === 'de'
      ? (sense.raw_tags ?? []).filter((t) => !/^Hilfsverb/.test(t) && t.length <= 60)
      : []
  const all = [...new Set([...own, ...notes])]
  return all.length ? `(${all.join(', ')}) ${gloss}` : gloss
}

async function wiktionary(language: string, path: string, version: string, out: string) {
  const dictionary = new Dictionary()
  const raw = createReadStream(path, { highWaterMark: 1 << 20 })
  const input = path.endsWith('.gz') ? raw.pipe(createGunzip()) : raw
  const mark = `"lang_code": "${language}"`
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    // Cheaper than parsing every other language's words.
    if (!line.includes(mark)) continue
    const page = JSON.parse(line) as WiktionaryPage
    const { word, senses = [], forms = [] } = page
    if (!word || page.lang_code !== language || page.pos === 'character') continue
    const definitions: string[] = []
    for (const sense of senses) {
      const gloss = clean(sense.glosses?.at(-1) ?? '')
      const of = (sense.form_of ?? []).map((f) => clean(f.word))
      const spellings = (sense.alt_of ?? []).map((f) => clean(f.word))
      const spelling = language === 'en' ? SPELLING_OF.exec(gloss)?.[1] : undefined
      if (spelling) spellings.push(spelling)
      for (const lemma of of) dictionary.addForm(word, lemma, page.pos ?? '')
      for (const lemma of spellings) dictionary.addForm(word, lemma, page.pos ?? '', true)
      // "Contraction of do not" says it all, and leads to no word.
      if ([...of, ...spellings].every((lemma) => lemma.includes(' '))) {
        const text = describe(sense, language)
        if (text) definitions.push(text)
      }
    }
    const pos =
      language === 'en' ? (ENGLISH_POS[page.pos ?? ''] ?? '') : clean(page.pos_title ?? '')
    dictionary.add(word, pos, page.pos ?? '', definitions)
    if (!definitions.length) continue
    for (const { form, tags = [] } of forms) {
      // German names list others like them ("Strasser", "Strasse"), without saying so.
      const inflected = /nominative|genitive|dative|accusative|singular|plural/
      if (language === 'de' && page.pos === 'name' && !tags.some((t) => inflected.test(t))) continue
      const one = clean(form.replace(/^\((?:der|die|das|des|dem|den)\) |!$/g, ''))
      if (!/^[\p{L}'’-]{2,}$/u.test(one)) continue
      if (tags.some((t) => /alternative|auxiliary|romanization|table-tags|class/.test(t))) continue
      dictionary.addForm(one, word, page.pos ?? '')
    }
  }
  await dictionary.write(out, {
    id: `${language}-wiktionary`,
    name: language === 'de' ? 'Wiktionary (Deutsch)' : 'Wiktionary (English)',
    language,
    version,
    license: 'CC BY-SA 4.0',
    source: `https://${language}.wiktionary.org/`,
  })
}

const [kind, ...args] = process.argv.slice(2)
if (kind === 'wordnet' && args.length === 3) {
  await wordNet(args[0]!, args[1]!, args[2]!)
} else if (kind === 'wiktionary' && args.length === 4 && /^(en|de)$/.test(args[0]!)) {
  await wiktionary(args[0]!, args[1]!, args[2]!, args[3]!)
} else {
  console.error('See the top of this file for how to run it.')
  process.exit(1)
}
