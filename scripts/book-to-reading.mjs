#!/usr/bin/env node
/**
 * book-to-reading
 *
 * EPUB → chapterised markdown for Marginalia reading mode.
 *
 * Pipeline:
 *   1. Pandoc converts EPUB → flat markdown.
 *   2. Detect chapter boundaries using Ammous-style `.chapterNumber` / `.chapterTitle` spans.
 *   3. For each chapter: strip pandoc noise (`[]{#id}`, `[text]{.class}`), collapse whitespace,
 *      split into paragraphs on blank lines, tag each with `<!-- pid:ch-NN-NNN -->`.
 *   4. Write `reading/<slug>/chapters/ch-NN.md` + `book.json` + `manifest.json`.
 *
 * Idempotent: re-running overwrites `chapters/*.md`, `book.json`, `manifest.json`. Other files
 * in the reading dir (annotations.json, resonance.json, sessions.log) are left untouched.
 *
 * Usage:
 *   node scripts/book-to-reading.mjs \
 *     --epub ~/Downloads/btc-books/bitcoin-standard-v2.epub \
 *     --slug bitcoin-standard-ammous \
 *     --title "The Bitcoin Standard" \
 *     --author "Saifedean Ammous"
 */

import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'

// ─── CLI parsing ─────────────────────────────────────────────────────────

function parseArgs(argv) {
  const out = {}
  for (let i = 2; i < argv.length; i += 2) {
    const k = argv[i]
    const v = argv[i + 1]
    if (!k?.startsWith('--')) throw new Error(`Unexpected arg: ${k}`)
    out[k.slice(2)] = v
  }
  return out
}

const args = parseArgs(process.argv)
const EPUB = resolve((args.epub ?? '~/Downloads/btc-books/bitcoin-standard-v2.epub').replace(/^~/, homedir()))
const SLUG = args.slug ?? 'bitcoin-standard-ammous'
const TITLE = args.title ?? 'The Bitcoin Standard'
const AUTHOR = args.author ?? 'Saifedean Ammous'
const OUT_ROOT = resolve((args.out ?? '~/SecondBrain/reading').replace(/^~/, homedir()))
const BOOK_DIR = join(OUT_ROOT, SLUG)
const CHAPTERS_DIR = join(BOOK_DIR, 'chapters')

if (!existsSync(EPUB)) {
  console.error(`ERROR: EPUB not found at ${EPUB}`)
  process.exit(1)
}

// ─── Pandoc: EPUB → flat markdown ────────────────────────────────────────

const tmpMd = join(tmpdir(), `book-to-reading-${randomBytes(6).toString('hex')}.md`)
console.log(`[1/4] Pandoc: ${EPUB} → ${tmpMd}`)
execFileSync('pandoc', [EPUB, '-o', tmpMd, '--wrap=none'], { stdio: 'inherit' })
const flat = readFileSync(tmpMd, 'utf8')

// ─── Chapter detection ───────────────────────────────────────────────────

/**
 * Ammous v2 EPUB pattern: each chapter opens with a line like
 *   # []{#c03.xhtml_Page_17 ...}[]{#c03.xhtml_c03}[[Chapter 3]{...}]{.chapterNumber} [[Monetary Metals]{...}]{.chapterTitle}
 * Match via the `_c(NN).xhtml_c(NN)` anchor, then pull the chapter number and title.
 */
const CHAPTER_HEADING = /^# .*#c(\d{2})\.xhtml_c\1.*?\[\[Chapter \d+\]\{[^}]+\}\]\{\.chapterNumber\}\s*\[\[([^\]]+)\]\{[^}]+\}\]\{\.chapterTitle\}/

/**
 * Sub-headings inside a chapter look like `## [Title]{attrs} {#anchor}`.
 * We keep them; two patterns open the footnote apparatus and everything
 * after them (up to the next chapter boundary) is discarded:
 *   - `## [Notes]{...}` — the Kobo-style notes heading
 *   - `::: {.noteSet .rearnotes}` — the pandoc rearnotes fenced div
 */
const NOTES_HEADING = /^## .*?\[Notes\]\{[^}]+\}/
const NOTES_FENCE = /^:{3,}\s*\{[^}]*\.(noteSet|rearnotes)\b/

const lines = flat.split('\n')
const chapters = []
let current = null

for (const line of lines) {
  const m = line.match(CHAPTER_HEADING)
  if (m) {
    if (current) chapters.push(current)
    current = {
      number: parseInt(m[1], 10),
      title: m[2].trim().replace(/\\(['"`])/g, '$1'),
      bodyLines: [],
      inNotes: false,
    }
    continue
  }
  if (!current) continue
  if (NOTES_HEADING.test(line) || NOTES_FENCE.test(line)) {
    current.inNotes = true
    continue
  }
  if (current.inNotes) continue
  current.bodyLines.push(line)
}
if (current) chapters.push(current)

if (chapters.length === 0) {
  console.error('ERROR: zero chapters detected — heading regex did not match.')
  process.exit(1)
}
console.log(`[2/4] Detected ${chapters.length} chapters.`)

// ─── Clean pandoc noise + paragraph split ────────────────────────────────

/**
 * Strip pandoc/EPUB noise so the chapter body reads as plain prose:
 *   - Span wrappers `[text]{attrs}` → `text` (applied repeatedly for nesting)
 *   - Bare anchor spans `[]{#id}` removed
 *   - Pandoc fenced divs `::: {.class}` / bare `:::` removed
 *   - Residual HTML tags `<div>`, `</div>`, etc. stripped
 *   - Footnote reference markers `^[N](...){...}^` removed
 *   - Backslash-escaped quotes unescaped
 *   - Trailing heading anchors `{#heading-id}` stripped
 */
function cleanSpans(s) {
  let prev
  do {
    prev = s
    s = s.replace(/\[\]\{[^}]*\}/g, '')
    s = s.replace(/\[([^\[\]]*)\]\{[^}]*\}/g, '$1')
  } while (s !== prev)
  s = s.replace(/\s*\{#[^}]+\}\s*$/gm, '')
  s = s.replace(/^\s*:{3,}.*$/gm, '')
  s = s.replace(/<\/?[a-z][^>]*>/gi, '')
  s = s.replace(/\^\[\d+\]\([^)]*\)\{[^}]*\}\^/g, '')
  s = s.replace(/\\(['"`])/g, '$1')
  s = s.replace(/\\\[/g, '[').replace(/\\\]/g, ']')
  return s
}

/**
 * Cleaned chapter body → array of paragraph strings. Paragraphs are separated
 * by one or more blank lines; headings (lines starting with `##`+) become
 * their own paragraphs, preserved verbatim so the renderer can style them.
 */
function splitParagraphs(body) {
  const cleaned = cleanSpans(body).replace(/\r\n?/g, '\n')
  const paras = []
  let buf = []
  const flush = () => {
    const joined = buf.join(' ').replace(/\s+/g, ' ').trim()
    if (joined) paras.push(joined)
    buf = []
  }
  for (const raw of cleaned.split('\n')) {
    const line = raw.trimEnd()
    if (!line) {
      flush()
      continue
    }
    if (/^#{2,6}\s/.test(line)) {
      flush()
      paras.push(line.trim())
      continue
    }
    buf.push(line.trim())
  }
  flush()
  return paras.filter((p) => p.length > 0)
}

// ─── Emit chapter files + manifest ───────────────────────────────────────

mkdirSync(CHAPTERS_DIR, { recursive: true })

const manifest = {
  slug: SLUG,
  title: TITLE,
  author: AUTHOR,
  generated: new Date().toISOString(),
  chapters: [],
}

console.log(`[3/4] Writing chapters to ${CHAPTERS_DIR}/`)
for (const ch of chapters) {
  const n = String(ch.number).padStart(2, '0')
  const body = ch.bodyLines.join('\n')
  const paras = splitParagraphs(body)
  const pids = []
  const rendered = [
    `# Chapter ${ch.number} — ${ch.title}`,
    '',
    ...paras.flatMap((p, i) => {
      const pid = `ch-${n}-${String(i + 1).padStart(3, '0')}`
      pids.push(pid)
      return [`<!-- pid:${pid} -->`, p, '']
    }),
  ]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd() + '\n'

  const filename = `ch-${n}.md`
  writeFileSync(join(CHAPTERS_DIR, filename), rendered, 'utf8')
  manifest.chapters.push({
    number: ch.number,
    title: ch.title,
    file: `chapters/${filename}`,
    paragraph_count: paras.length,
    first_pid: pids[0] ?? null,
    last_pid: pids[pids.length - 1] ?? null,
  })
}

// ─── book.json + manifest.json ───────────────────────────────────────────

const book = {
  slug: SLUG,
  title: TITLE,
  author: AUTHOR,
  source_epub: EPUB,
  generated: manifest.generated,
  wiki_reference: `wiki/references/${SLUG.split('-').slice(0, -1).join('-')}.md`,
}
writeFileSync(join(BOOK_DIR, 'book.json'), JSON.stringify(book, null, 2) + '\n', 'utf8')
writeFileSync(join(BOOK_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')

console.log(`[4/4] Wrote book.json, manifest.json for ${chapters.length} chapters.`)
console.log(`\nDone: ${BOOK_DIR}/`)
for (const c of manifest.chapters) {
  console.log(`  ch-${String(c.number).padStart(2, '0')}  ${c.title.padEnd(32)}  ${c.paragraph_count} paragraphs`)
}
