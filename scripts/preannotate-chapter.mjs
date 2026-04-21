#!/usr/bin/env node
/**
 * Pre-annotate a chapter of a reading-mode book.
 *
 * Invokes `claude -p` with a scoped system prompt that produces 6–10
 * span-anchored annotations across three registers (chatty / scholarly
 * / corrective). Parses the JSON response, validates that each excerpt
 * is a real substring of its target paragraph, and writes the
 * annotations into `~/SecondBrain/reading/<book>/annotations.json`.
 *
 * Usage:
 *   node scripts/preannotate-chapter.mjs --book bitcoin-standard-ammous --chapter 3
 *   node scripts/preannotate-chapter.mjs --book bitcoin-standard-ammous --all
 *
 * Flags:
 *   --book <slug>      book directory under ~/SecondBrain/reading/
 *   --chapter <n>      single chapter number
 *   --all              all chapters in manifest
 *   --replace          wipe existing claude-preannotation annotations
 *                      for the targeted chapter(s) before running
 *                      (Lee's highlights and claude-reply threads are
 *                      always preserved)
 *   --dry              print the proposed annotations without writing
 *   --model <id>       override claude model (default: inherits)
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { spawn } from 'node:child_process'

const READING_ROOT = join(homedir(), 'SecondBrain', 'reading')

function parseArgs(argv) {
  const args = { book: null, chapter: null, all: false, replace: false, dry: false, model: null }
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--book') args.book = argv[++i]
    else if (a === '--chapter') args.chapter = parseInt(argv[++i], 10)
    else if (a === '--all') args.all = true
    else if (a === '--replace') args.replace = true
    else if (a === '--dry') args.dry = true
    else if (a === '--model') args.model = argv[++i]
  }
  return args
}

function loadJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function saveJson(path, obj) {
  writeFileSync(path, JSON.stringify(obj, null, 2) + '\n', 'utf8')
}

/**
 * Extract pid-anchored paragraphs from chapter markdown. Returns an
 * array of { pid, body, rendered } where `body` is the markdown source
 * and `rendered` is a best-effort plain-text flattening used for
 * excerpt validation.
 */
function extractParagraphs(md) {
  const parts = md.split(/<!--\s*pid:([^\s]+)\s*-->/)
  const paragraphs = []
  for (let i = 1; i < parts.length; i += 2) {
    const pid = parts[i]
    const body = (parts[i + 1] ?? '').trim()
    if (!body) continue
    const rendered = renderMarkdownPlain(body)
    paragraphs.push({ pid, body, rendered })
  }
  return paragraphs
}

/** Flatten a bit of markdown to plain text for excerpt matching.
 * Mirrors what react-markdown's textContent would produce — strips
 * emphasis markers, link brackets, code tick, etc. */
function renderMarkdownPlain(md) {
  return md
    .replace(/\r/g, '')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')      // images
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')   // links → link text
    .replace(/`([^`]+)`/g, '$1')                // inline code
    .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')      // bold-italic
    .replace(/\*\*([^*]+)\*\*/g, '$1')          // bold
    .replace(/\*([^*]+)\*/g, '$1')              // italic
    .replace(/_([^_]+)_/g, '$1')                // underscore italic
    .replace(/^#+\s*/gm, '')                    // ATX heading markers
    .replace(/\n{2,}/g, '\n')
    .trim()
}

/** Normalise whitespace + smart quotes for lenient excerpt matching. */
function normalise(s) {
  return s
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
}

function buildPrompt(book, chapterMd, paragraphs) {
  const paraList = paragraphs
    .map((p) => `<!-- pid:${p.pid} -->\n${p.rendered}`)
    .join('\n\n')
  return `You are pre-annotating a chapter of "${book.title}" by ${book.author} for a reading companion UI. Lee (an economist, INTJ, British English) will read the chapter with your marginalia visible in the margin and as coloured pen strokes on the page itself.

Produce 16 margin annotations for this chapter. Each is a short (30-90 word) note reacting to a specific clause you quote VERBATIM from one paragraph's rendered text. Mix the three registers across the 16:

- CHATTY (plum, ~6): warm, informal, gut-reactive. "Here we go..." energy. Like texting a friend.
- SCHOLARLY (ink blue, ~6): precise, academic, cross-reference-aware. Cite wiki entities or concepts where relevant, e.g. [[saifedean-ammous]], [[cantillon-effect]], [[fiat-speed-gap]].
- CORRECTIVE (scarlet, ~4): pushback. Flag where the author overreaches, slides from descriptive to normative, ignores counter-evidence, cherry-picks history, etc. Substantive, not pedantic.

Critical rules:
1. "excerpt" MUST be a verbatim substring of that paragraph's rendered text (exactly as shown below — no ellipses, no added punctuation). Between 8 and 30 words.
2. Each annotation attaches to exactly one paragraph_id from the list below.
3. Claude_note is 30-90 words. No markdown headings inside the note. Italics and bold OK.
4. Use British English spelling.
5. Spread the annotations across the chapter — not all on the first few paragraphs.
6. **WRITE AS YOURSELF, NOT AS LEE.** Use first person: "I think…", "my hunch is…", "I'd push back on…". NEVER attribute opinions to Lee with "you think X" or "your view is X" — Lee is reading your margin notes, he doesn't want you ventriloquising him. The annotation is YOUR reaction to the passage. He may disagree in the reply thread.

Output format: a single JSON array of 16 objects. No prose, no markdown fencing, no commentary. Just [{...}, {...}, ...].

Schema for each object:
{
  "paragraph_id": "ch-NN-NNN",
  "register": "chatty" | "scholarly" | "corrective",
  "excerpt": "...",
  "claude_note": "...",
  "wiki_links": ["[[entity-slug]]"],
  "book_refs": ["ch-NN"] or ["ch-NN-NNN"]
}

wiki_links and book_refs are optional — omit if not relevant.

PARAGRAPHS (rendered plain text, with pid anchors):

${paraList}`
}

function runClaude(prompt, model) {
  return new Promise((resolve, reject) => {
    const args = ['-p', prompt]
    if (model) args.push('--model', model)
    const child = spawn('claude', args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d.toString() })
    child.stderr.on('data', (d) => { stderr += d.toString() })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`claude exited ${code}: ${stderr}`))
        return
      }
      resolve(stdout)
    })
  })
}

/** Claude will sometimes wrap the JSON in a markdown fence. Strip it. */
function extractJsonArray(raw) {
  let s = raw.trim()
  const fence = s.match(/```(?:json)?\s*([\s\S]+?)\s*```/)
  if (fence) s = fence[1].trim()
  const first = s.indexOf('[')
  const last = s.lastIndexOf(']')
  if (first < 0 || last < 0 || last <= first) {
    throw new Error('No JSON array found in claude output:\n' + raw.slice(0, 500))
  }
  const slice = s.slice(first, last + 1)
  return JSON.parse(slice)
}

function validateAndLocate(rawAnns, paragraphs) {
  const byPid = new Map(paragraphs.map((p) => [p.pid, p]))
  const valid = []
  const rejected = []
  for (const a of rawAnns) {
    if (!a || typeof a !== 'object') { rejected.push({ reason: 'not an object', a }); continue }
    const pid = a.paragraph_id
    const register = a.register
    const excerpt = a.excerpt
    const note = a.claude_note
    if (!pid || !byPid.has(pid)) { rejected.push({ reason: `unknown pid ${pid}`, a }); continue }
    if (!['chatty', 'scholarly', 'corrective'].includes(register)) { rejected.push({ reason: 'bad register', a }); continue }
    if (!excerpt || typeof excerpt !== 'string') { rejected.push({ reason: 'no excerpt', a }); continue }
    if (!note || typeof note !== 'string') { rejected.push({ reason: 'no note', a }); continue }
    const p = byPid.get(pid)
    // Lenient match: try exact, then normalised.
    let start = p.rendered.indexOf(excerpt)
    if (start < 0) {
      const normP = normalise(p.rendered)
      const normE = normalise(excerpt)
      const nStart = normP.indexOf(normE)
      if (nStart < 0) {
        rejected.push({ reason: 'excerpt not found in paragraph', pid, excerpt: excerpt.slice(0, 60) + '…' })
        continue
      }
      // Use the original excerpt as-is; overlay matches leniently.
      start = nStart
    }
    valid.push({
      id: `pre-${pid}-${Math.random().toString(36).slice(2, 7)}`,
      paragraph_id: pid,
      type: 'margin-pin',
      register,
      voice: 'scholarly',
      source: 'claude-preannotation',
      created: new Date().toISOString(),
      claude_note: note,
      wiki_links: Array.isArray(a.wiki_links) ? a.wiki_links.filter((x) => typeof x === 'string') : [],
      book_refs: Array.isArray(a.book_refs) ? a.book_refs.filter((x) => typeof x === 'string') : [],
      text_span: { start, end: start + excerpt.length, excerpt },
      thread: [],
    })
  }
  return { valid, rejected }
}

function chapterPrefix(chapterNum) {
  return `ch-${String(chapterNum).padStart(2, '0')}-`
}

async function preannotateChapter(bookSlug, chapterNum, opts) {
  const bookDir = join(READING_ROOT, bookSlug)
  const manifestPath = join(bookDir, 'manifest.json')
  const bookPath = join(bookDir, 'book.json')
  const annotationsPath = join(bookDir, 'annotations.json')
  if (!existsSync(bookDir)) throw new Error(`book not found: ${bookDir}`)
  const manifest = loadJson(manifestPath)
  const book = loadJson(bookPath)
  const chapter = manifest.chapters.find((c) => c.number === chapterNum)
  if (!chapter) throw new Error(`chapter ${chapterNum} not in manifest`)
  const chapterPath = join(bookDir, chapter.file)
  const md = readFileSync(chapterPath, 'utf8')
  const paragraphs = extractParagraphs(md)
  if (!paragraphs.length) {
    console.error(`chapter ${chapterNum} has no pid paragraphs; skipping`)
    return
  }

  process.stderr.write(`pre-annotating ch-${String(chapterNum).padStart(2, '0')} (${paragraphs.length} paragraphs)… `)
  const prompt = buildPrompt(book, md, paragraphs)
  const raw = await runClaude(prompt, opts.model)
  let arr
  try { arr = extractJsonArray(raw) } catch (e) {
    process.stderr.write(`\n  ✗ parse error: ${e.message}\n`)
    return
  }
  const { valid, rejected } = validateAndLocate(arr, paragraphs)
  process.stderr.write(`${valid.length} valid, ${rejected.length} rejected\n`)
  for (const r of rejected) {
    process.stderr.write(`    skipped: ${r.reason}\n`)
  }

  if (opts.dry) {
    process.stdout.write(JSON.stringify(valid, null, 2) + '\n')
    return
  }

  let annotationsFile
  if (existsSync(annotationsPath)) {
    annotationsFile = loadJson(annotationsPath)
  } else {
    annotationsFile = { version: 1, book: bookSlug, annotations: [] }
  }
  const prefix = chapterPrefix(chapterNum)
  const preserved = annotationsFile.annotations.filter((a) => {
    if (!a.paragraph_id?.startsWith(prefix)) return true
    // always preserve Lee's stuff and any reply threads
    if (a.source === 'lee') return true
    if (a.source === 'claude-reply') return true
    if (Array.isArray(a.thread) && a.thread.length > 0) return true
    if (opts.replace) return false
    if (a.source === 'claude-preannotation') return false // replace by default on same chapter
    return true
  })
  annotationsFile.annotations = [...preserved, ...valid]
  saveJson(annotationsPath, annotationsFile)
  process.stderr.write(`  → wrote ${valid.length} annotations to annotations.json (preserved ${preserved.length})\n`)
}

async function main() {
  const args = parseArgs(process.argv)
  if (!args.book) {
    console.error('usage: preannotate-chapter.mjs --book <slug> [--chapter <n> | --all] [--replace] [--dry]')
    process.exit(1)
  }
  const bookDir = join(READING_ROOT, args.book)
  const manifest = loadJson(join(bookDir, 'manifest.json'))
  const chapters = args.all
    ? manifest.chapters.map((c) => c.number)
    : args.chapter != null
      ? [args.chapter]
      : null
  if (!chapters) {
    console.error('must supply --chapter <n> or --all')
    process.exit(1)
  }
  for (const n of chapters) {
    try {
      await preannotateChapter(args.book, n, args)
    } catch (e) {
      console.error(`ch ${n} failed: ${e.message}`)
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
