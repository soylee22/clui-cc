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
// Strategy: try detectors in priority order. First one that finds >= 2
// chapter boundaries wins. Book EPUBs are wildly inconsistent in how they
// encode chapter structure, so we need multiple fallbacks.

/** Ammous-v2-specific: `.chapterNumber` + `.chapterTitle` pandoc spans. */
const AMMOUS_HEADING = /^# .*#c(\d{2})\.xhtml_c\1.*?\[\[Chapter \d+\]\{[^}]+\}\]\{\.chapterNumber\}\s*\[\[([^\]]+)\]\{[^}]+\}\]\{\.chapterTitle\}/

/** Notes/endnote apparatus — always skipped once entered. */
const NOTES_HEADING = /^## .*?\[Notes\]\{[^}]+\}/
const NOTES_FENCE = /^:{3,}\s*\{[^}]*\.(noteSet|rearnotes)\b/

/** Strip pandoc span markup from a heading line to extract plain text. */
function stripHeadingText(line) {
  let s = line.replace(/^#+\s*/, '')
  let prev
  do {
    prev = s
    s = s.replace(/\[\]\{[^}]*\}/g, '')
    s = s.replace(/\[([^\[\]]*)\]\{[^}]*\}/g, '$1')
  } while (s !== prev)
  s = s.replace(/\s*\{#[^}]+\}\s*$/g, '')
  s = s.replace(/\\(['"`])/g, '$1').replace(/\s+/g, ' ').trim()
  return s
}

/** Try detector A — Ammous-style. */
function detectAmmous(lines) {
  const chapters = []
  let current = null
  for (const line of lines) {
    const m = line.match(AMMOUS_HEADING)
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
    if (NOTES_HEADING.test(line) || NOTES_FENCE.test(line)) { current.inNotes = true; continue }
    if (current.inNotes) continue
    current.bodyLines.push(line)
  }
  if (current) chapters.push(current)
  return chapters
}

/** Try detector B — any H1 heading matching "Chapter N: Title" or "CHAPTER N"
 * (with Arabic or Roman numerals). Extracts number + title explicitly. */
function detectChapterN(lines) {
  const pattern = /^#\s+(?:\[?\s*)?(?:CHAPTER|Chapter)\s+([\divxlcDIVXLCM]+)\b[:\.\s—-]*(.*)$/
  const roman = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 }
  function parseNumber(s) {
    const asInt = parseInt(s, 10)
    if (Number.isFinite(asInt) && !isNaN(asInt)) return asInt
    // Roman numeral parse
    const up = s.toUpperCase()
    let total = 0
    for (let i = 0; i < up.length; i++) {
      const v = roman[up[i]]
      const next = roman[up[i + 1]]
      if (!v) return null
      if (next && next > v) total -= v
      else total += v
    }
    return total || null
  }
  const chapters = []
  let current = null
  let seq = 0
  for (const line of lines) {
    const m = line.match(pattern)
    if (m) {
      if (current) chapters.push(current)
      seq += 1
      const num = parseNumber(m[1]) ?? seq
      const rawTitle = stripHeadingText(m[2] || '')
      current = {
        number: num,
        title: rawTitle || `Chapter ${num}`,
        bodyLines: [],
        inNotes: false,
      }
      continue
    }
    if (!current) continue
    if (NOTES_HEADING.test(line) || NOTES_FENCE.test(line)) { current.inNotes = true; continue }
    if (current.inNotes) continue
    current.bodyLines.push(line)
  }
  if (current) chapters.push(current)
  return chapters
}

/** Try detector C — every H1 heading is a chapter. Number is sequential,
 * title is the heading text. Handles generic fiction/non-fiction EPUBs
 * without explicit "Chapter N" phrasing. */
function detectEveryH1(lines) {
  const pattern = /^#\s+(.+)$/
  const chapters = []
  let current = null
  let seq = 0
  for (const line of lines) {
    // Never treat markdown H1 line INSIDE a pandoc raw span as a chapter boundary.
    if (/^#{2,}/.test(line)) {
      if (current) current.bodyLines.push(line)
      continue
    }
    const m = line.match(pattern)
    if (m) {
      if (current) chapters.push(current)
      seq += 1
      const title = stripHeadingText(m[1]) || `Chapter ${seq}`
      current = { number: seq, title, bodyLines: [], inNotes: false }
      continue
    }
    if (!current) continue
    if (NOTES_HEADING.test(line) || NOTES_FENCE.test(line)) { current.inNotes = true; continue }
    if (current.inNotes) continue
    current.bodyLines.push(line)
  }
  if (current) chapters.push(current)
  return chapters
}

/** Try detector D — H2 headings as chapters. Last resort for EPUBs
 * that use H1 only for the book title. */
function detectEveryH2(lines) {
  const pattern = /^##\s+(.+)$/
  const chapters = []
  let current = null
  let seq = 0
  for (const line of lines) {
    const m = line.match(pattern)
    if (m) {
      if (current) chapters.push(current)
      seq += 1
      const title = stripHeadingText(m[1]) || `Section ${seq}`
      current = { number: seq, title, bodyLines: [], inNotes: false }
      continue
    }
    if (!current) continue
    current.bodyLines.push(line)
  }
  if (current) chapters.push(current)
  return chapters
}

/** Try detector E — TOC-driven. Scans the whole document for
 * `[Chapter N / Part N / Section N](#anchor)` style links (which only
 * appear inside the TOC — the body doesn't use chapter-numbered links
 * within prose). Dedupes, then splits the body on `[]{#anchor}`
 * occurrences. Handles Knopf/Penguin/O'Reilly/most mainstream EPUBs
 * that encode chapter boundaries via anchors rather than headings.
 *
 * This is simpler and more robust than trying to track pandoc fenced
 * div depth — those fences nest in wildly inconsistent ways across
 * publishers. The TOC-link pattern itself is a reliable signal.
 */
function detectToc(lines) {
  const linkRe = /\[([^\[\]]{1,80})\]\(#([^)]+)\)/g
  const seen = new Set()
  const pairs = []
  for (const line of lines) {
    let m
    linkRe.lastIndex = 0
    while ((m = linkRe.exec(line)) !== null) {
      const title = stripHeadingText(m[1]).trim()
      const anchor = m[2]
      if (!anchor || seen.has(anchor)) continue
      // Keep only chapter-like link texts OR anchors that look like
      // chapter files. Front-matter items (epigraph, copyright) are
      // filtered later by body-length.
      const looksLikeChapter =
        /^(Chapter|Ch\.?|Part|Section|Prologue|Epilogue|Introduction|Preface|Foreword)\s+[\divxlcIVXLC]*/i.test(title)
        || /^\d+[\.:\s]/.test(title)
        || /^[IVXLCDM]{1,6}[\.:\s]/.test(title)
        || /[_.\/]c\d{1,3}[_.]/i.test(anchor)
        || /[_.\/]p\d{1,3}[_.]/i.test(anchor)
      if (!looksLikeChapter) continue
      seen.add(anchor)
      pairs.push({ title, anchor })
    }
  }
  if (pairs.length < 2) return []

  const chapterLike = pairs

  // Find the body-line index where each anchor first appears as a bare
  // anchor span `[]{#<anchor> ...}`. Skip the TOC occurrences (they're
  // link targets, not the anchor definition). We take the LAST bare
  // occurrence for each anchor in case the TOC repeats the pattern — the
  // chapter body anchor is always later than the TOC link.
  const anchorRe = (a) => new RegExp('\\[\\]\\{#' + a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:[\\s}]|$)')
  const anchorLine = new Map()
  for (const { anchor } of chapterLike) {
    const re = anchorRe(anchor)
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) anchorLine.set(anchor, i)
    }
  }
  // Drop any chapters whose anchor isn't actually present in the body.
  const located = chapterLike.filter((p) => anchorLine.has(p.anchor))
  if (located.length < 2) return []

  // 5. Sort by body position, slice between consecutive anchors.
  located.sort((a, b) => anchorLine.get(a.anchor) - anchorLine.get(b.anchor))
  const chapters = []
  for (let i = 0; i < located.length; i++) {
    const startLine = anchorLine.get(located[i].anchor)
    const endLine = i + 1 < located.length ? anchorLine.get(located[i + 1].anchor) : lines.length
    const bodyLines = lines.slice(startLine, endLine)
    // Strip the anchor span line itself from the body to keep prose clean.
    const clean = bodyLines.filter((l) => !anchorRe(located[i].anchor).test(l))
    // Prefer a title derived from the anchor's chapter number when the
    // TOC title is just "Chapter N" (common), to keep things consistent.
    let title = located[i].title
    const numMatch = located[i].anchor.match(/c(\d{1,3})/)
    const number = numMatch ? parseInt(numMatch[1], 10) : i + 1
    chapters.push({ number, title, bodyLines: clean, inNotes: false })
  }
  return chapters
}

const lines = flat.split('\n')
let chapters = detectToc(lines)
let strategy = 'toc'
if (chapters.length < 2) { chapters = detectAmmous(lines); strategy = 'ammous' }
if (chapters.length < 2) { chapters = detectChapterN(lines); strategy = 'chapter-n' }
if (chapters.length < 2) { chapters = detectEveryH1(lines); strategy = 'every-h1' }
if (chapters.length < 2) { chapters = detectEveryH2(lines); strategy = 'every-h2' }

// Filter out front-matter chapters that are clearly not content (TOC,
// copyright, etc.) — heuristic: body under 150 chars or title matches
// known non-content words.
const NON_CONTENT = /^(contents|table of contents|copyright|colophon|title|title page|dedication|epigraph|about the author|acknowledg(?:e?)ments?|by the same author|also by|praise for|cover|front matter|index|notes|bibliography|references)$/i
chapters = chapters.filter((c) => {
  if (NON_CONTENT.test(c.title.trim())) return false
  const bodyLen = c.bodyLines.join(' ').replace(/\s+/g, '').length
  return bodyLen >= 300
})

// Re-number sequentially after filtering so manifest numbers stay dense.
chapters.forEach((c, i) => { c.number = i + 1 })

if (chapters.length === 0) {
  console.error('ERROR: zero chapters detected — all detectors failed.')
  console.error('Ammous, chapter-n, every-h1, every-h2 heuristics yielded 0 chapters each.')
  console.error('First 20 lines of flat markdown for reference:')
  for (const l of lines.slice(0, 20)) console.error(`    ${l}`)
  process.exit(1)
}
console.log(`[2/4] Detected ${chapters.length} chapters via "${strategy}" strategy.`)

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
