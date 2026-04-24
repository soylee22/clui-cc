#!/usr/bin/env node
/**
 * Pre-annotate a chapter of a reading-mode book.
 *
 * Two Claude calls per chapter:
 *   1. Margin pins — 16 span-anchored annotations mixing registers
 *      (chatty/scholarly/corrective), with cross-chapter awareness
 *      via prior-chapter summaries and an explicit anti-tic rule.
 *   2. Chapter summary — structured recap + cumulative state +
 *      motifs list. Drives cross-chapter awareness for later chapters
 *      AND emits two end-of-chapter pins: "🎬 it happened" (plot recap)
 *      and "🧭 so far" (cumulative state across all chapters to date).
 *
 * Artifacts:
 *   - reading/<slug>/annotations.json    (margin pins + recap + so-far)
 *   - reading/<slug>/summaries.json       (structured chapter memory)
 *
 * Usage:
 *   node scripts/preannotate-chapter.mjs --book <slug> --chapter <n>
 *   node scripts/preannotate-chapter.mjs --book <slug> --all
 *
 * Flags:
 *   --book <slug>      book directory under ~/SecondBrain/reading/
 *   --chapter <n>      single chapter number
 *   --all              all chapters in manifest
 *   --replace          wipe existing claude-preannotation + recap +
 *                      so-far annotations for the targeted chapters
 *                      before running. Lee's highlights and any reply
 *                      threads are always preserved.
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

function loadJson(path, fallback) {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return fallback }
}

function saveJson(path, obj) {
  writeFileSync(path, JSON.stringify(obj, null, 2) + '\n', 'utf8')
}

/** Extract pid-anchored paragraphs with markdown-stripped body text. */
function extractParagraphs(md) {
  const parts = md.split(/<!--\s*pid:([^\s]+)\s*-->/)
  const paragraphs = []
  for (let i = 1; i < parts.length; i += 2) {
    const pid = parts[i]
    const body = (parts[i + 1] ?? '').trim()
    if (!body) continue
    paragraphs.push({ pid, body, rendered: renderMarkdownPlain(body) })
  }
  return paragraphs
}

function renderMarkdownPlain(md) {
  return md
    .replace(/\r/g, '')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

function normalise(s) {
  return s
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Build the prior-chapter context block to inject into a chapter's
 * prompts. Chains summaries of chapters 1..N-1 so Claude knows what's
 * been established. Keeps each summary's essentials only (recap + so_far
 * + motifs) to stay under token budget. */
function buildPriorContext(summaries, currentChapterNum) {
  const prior = summaries
    .filter((s) => s.chapter < currentChapterNum)
    .sort((a, b) => a.chapter - b.chapter)
  if (prior.length === 0) return ''
  const blocks = prior.map((s) => {
    const lines = [`Chapter ${s.chapter}${s.title ? ` — ${s.title}` : ''}:`]
    if (s.recap) lines.push(`  Recap: ${s.recap}`)
    if (Array.isArray(s.motifs) && s.motifs.length) lines.push(`  Motifs: ${s.motifs.join('; ')}`)
    if (Array.isArray(s.characters_introduced) && s.characters_introduced.length) lines.push(`  Characters: ${s.characters_introduced.join(', ')}`)
    if (Array.isArray(s.open_questions) && s.open_questions.length) lines.push(`  Open: ${s.open_questions.join(' / ')}`)
    return lines.join('\n')
  })
  const soFar = prior[prior.length - 1]?.so_far
  return [
    `PRIOR CHAPTER MEMORY (what Lee has already read — use this for cross-chapter resonance, foreshadow where fitting, NEVER spoil what comes next which you haven't seen yet):`,
    blocks.join('\n\n'),
    soFar ? `\nCumulative state after chapter ${prior[prior.length - 1].chapter}: ${soFar}` : '',
  ].filter(Boolean).join('\n')
}

function buildPinsPrompt(book, chapter, paragraphs, priorContext) {
  const paraList = paragraphs
    .map((p) => `<!-- pid:${p.pid} -->\n${p.rendered}`)
    .join('\n\n')
  return `You are pre-annotating Chapter ${chapter.number}${chapter.title ? ` ("${chapter.title}")` : ''} of "${book.title}" by ${book.author} for a reading companion UI. Lee (British English, INTJ) is reading with your marginalia visible as coloured pen strokes on the page and as margin cards on the right.

${priorContext}

Produce 16 margin annotations on this chapter. Each reacts to a specific clause you quote VERBATIM from one paragraph. Mix three registers — but FLEXIBLY, based on the chapter's texture:

- CHATTY (plum): warm, gut-reactive, like texting a friend. "Oh here we go." "Love this detail." Best for atmospheric or evocative passages, small character beats, sensory moments.
- SCHOLARLY (ink blue): precise, analytical, cross-reference-aware. For craft observations (narrative technique, imagery, structure), intellectual points, or when you want to cite [[wiki-entity]] links.
- CORRECTIVE (scarlet): substantive pushback. Where the author overreaches, the prose thuds, a character beat rings false, or the argument is shaky. Literary fiction: use sparingly unless the writing genuinely misfires. Polemical non-fiction: use liberally.

Balance guidance for THIS chapter (not a hard rule):
- Literary fiction, well-written: lean chatty + scholarly, maybe 1-2 corrective.
- Polemical or argumentative non-fiction: heavier corrective, fewer chatty.
- Really bad writing or weak argument: lean hard into corrective (8+ is fine).
- Quietly evocative chapter: could be all chatty + scholarly, no corrective at all.
Use your judgment. 16 total. Weight fits the material.

CRITICAL rules:
1. "excerpt" MUST be a verbatim substring of that paragraph's rendered text (exact — no ellipses, no added punctuation). Between 8 and 30 words.
2. Each annotation attaches to exactly one paragraph_id from the list below.
3. claude_note is 30-90 words. No markdown headings inside. Italics and bold OK.
4. British English spelling.
5. Spread across the chapter — not all front-loaded.
6. **WRITE AS YOURSELF, NOT AS LEE.** First person only — "I think", "my hunch is", "I'd push back on". NEVER "your view", "you think X", or attribute opinions to Lee.
7. **STYLISTIC DIVERSITY is mandatory.** Do not repeat opening phrases. Do not rely on verbal tics ("doing a lot of work", "I'd push back here", "interesting choice"). Vary sentence structure — short punchy notes AND longer reflective ones. A scholarly pin can be three sentences or one. Don't sound like a template.
8. **Reference what's already happened** (prior chapters) when it resonates — recurring images, callbacks, echoes. This is cross-chapter memory, not a fresh start each chapter. Say "the shadow motif returns" not "here's an interesting shadow image" when the motif is established.
9. **Foreshadow, don't spoil.** You genuinely don't know what's in later chapters — so any "this feels loaded, curious where it lands" hints are safe. Never claim to know what comes next.

Output format: a single JSON array of 16 objects. No prose, no markdown fencing. Just [{...}, {...}, ...].

Schema per object:
{
  "paragraph_id": "ch-NN-NNN",
  "register": "chatty" | "scholarly" | "corrective",
  "excerpt": "verbatim substring, 8-30 words",
  "claude_note": "30-90 words, first person, no repeating tics",
  "wiki_links": ["[[entity-slug]]"],
  "book_refs": ["ch-NN"] or ["ch-NN-NNN"]
}

wiki_links and book_refs are optional.

PARAGRAPHS (rendered plain text, with pid anchors):

${paraList}`
}

function buildSummaryPrompt(book, chapter, paragraphs, priorContext) {
  const paraList = paragraphs
    .map((p) => `<!-- pid:${p.pid} -->\n${p.rendered}`)
    .join('\n\n')
  return `You are producing a structured chapter summary for the reading companion. This summary has two uses:
  (a) it compounds forward — the next chapter's pre-annotation call will see this summary so Claude knows what's been established.
  (b) it becomes two end-of-chapter margin pins shown to Lee: a "🎬 it happened" plot recap of THIS chapter, and a "🧭 so far" cumulative-state card covering chapters 1..N.

Book: "${book.title}" by ${book.author}
Chapter: ${chapter.number}${chapter.title ? ` — ${chapter.title}` : ''}

${priorContext}

Produce one JSON object:

{
  "recap": "What happened in THIS chapter. 80-140 words. Plot beats only, no commentary. Past tense. Name characters by the names used in the book. No spoilers of anything you don't yet know — only what happened in this chapter.",
  "so_far": "Cumulative narrative state AFTER this chapter — active arcs, who is where, what's been revealed, what's still open. 100-180 words. Reads like Lee's reminder card when he picks the book back up next week. Include the most important beats from BOTH prior chapters and this one.",
  "motifs": ["recurring image 1", "recurring image 2", ...],
  "characters_introduced": ["name (one-line who they are)", ...],
  "open_questions": ["mystery 1", "tension 2", ...]
}

Rules:
1. British English.
2. First person ONLY in recap/so_far if speaking as the annotator — but these fields are mostly neutral third-person plot description. It's fine to have zero first person.
3. NEVER reveal anything that wasn't in this chapter or prior chapters (you don't know the ending).
4. motifs: 2-6 items, short phrases. Include recurring ones from prior chapters if they continued here.
5. characters_introduced: only NEW characters this chapter. Empty array if none.
6. open_questions: 2-5 items. Include unresolved ones from prior chapters if they remain open.

Output format: the JSON object only. No prose, no fencing, no commentary.

CHAPTER:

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

function extractJson(raw, kind /* 'array' | 'object' */) {
  let s = raw.trim()
  const fence = s.match(/```(?:json)?\s*([\s\S]+?)\s*```/)
  if (fence) s = fence[1].trim()
  if (kind === 'array') {
    const first = s.indexOf('[')
    const last = s.lastIndexOf(']')
    if (first < 0 || last < 0 || last <= first) throw new Error('no JSON array found')
    return JSON.parse(s.slice(first, last + 1))
  }
  const first = s.indexOf('{')
  const last = s.lastIndexOf('}')
  if (first < 0 || last < 0 || last <= first) throw new Error('no JSON object found')
  return JSON.parse(s.slice(first, last + 1))
}

function validatePins(rawAnns, paragraphs) {
  const byPid = new Map(paragraphs.map((p) => [p.pid, p]))
  const valid = []
  const rejected = []
  for (const a of rawAnns) {
    if (!a || typeof a !== 'object') { rejected.push({ reason: 'not an object' }); continue }
    const pid = a.paragraph_id
    const register = a.register
    const excerpt = a.excerpt
    const note = a.claude_note
    if (!pid || !byPid.has(pid)) { rejected.push({ reason: `unknown pid ${pid}` }); continue }
    if (!['chatty', 'scholarly', 'corrective'].includes(register)) { rejected.push({ reason: 'bad register' }); continue }
    if (!excerpt || typeof excerpt !== 'string') { rejected.push({ reason: 'no excerpt' }); continue }
    if (!note || typeof note !== 'string') { rejected.push({ reason: 'no note' }); continue }
    const p = byPid.get(pid)
    let start = p.rendered.indexOf(excerpt)
    if (start < 0) {
      const normP = normalise(p.rendered)
      const normE = normalise(excerpt)
      const nStart = normP.indexOf(normE)
      if (nStart < 0) { rejected.push({ reason: 'excerpt not found', pid, excerpt: excerpt.slice(0, 60) + '…' }); continue }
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

function validateSummary(rawObj) {
  if (!rawObj || typeof rawObj !== 'object') throw new Error('summary not an object')
  const recap = typeof rawObj.recap === 'string' ? rawObj.recap.trim() : ''
  const so_far = typeof rawObj.so_far === 'string' ? rawObj.so_far.trim() : ''
  const motifs = Array.isArray(rawObj.motifs) ? rawObj.motifs.filter((x) => typeof x === 'string') : []
  const characters_introduced = Array.isArray(rawObj.characters_introduced) ? rawObj.characters_introduced.filter((x) => typeof x === 'string') : []
  const open_questions = Array.isArray(rawObj.open_questions) ? rawObj.open_questions.filter((x) => typeof x === 'string') : []
  if (!recap || !so_far) throw new Error('summary missing recap or so_far')
  return { recap, so_far, motifs, characters_introduced, open_questions }
}

function chapterPrefix(chapterNum) {
  return `ch-${String(chapterNum).padStart(2, '0')}-`
}

async function preannotateChapter(bookSlug, chapterNum, opts) {
  const bookDir = join(READING_ROOT, bookSlug)
  const manifestPath = join(bookDir, 'manifest.json')
  const bookPath = join(bookDir, 'book.json')
  const annotationsPath = join(bookDir, 'annotations.json')
  const summariesPath = join(bookDir, 'summaries.json')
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

  // Load prior-chapter summaries for context.
  const summariesFile = loadJson(summariesPath, { version: 1, book: bookSlug, chapters: [] })
  const priorContext = buildPriorContext(summariesFile.chapters ?? [], chapterNum)
  const lastPid = paragraphs[paragraphs.length - 1].pid

  process.stderr.write(`pre-annotating ch-${String(chapterNum).padStart(2, '0')} (${paragraphs.length} paragraphs, ${summariesFile.chapters?.filter((s) => s.chapter < chapterNum).length ?? 0} prior summaries)…\n`)

  // Pass 1 — margin pins
  let validPins = []
  try {
    const pinsPrompt = buildPinsPrompt(book, chapter, paragraphs, priorContext)
    const raw = await runClaude(pinsPrompt, opts.model)
    const arr = extractJson(raw, 'array')
    const { valid, rejected } = validatePins(arr, paragraphs)
    validPins = valid
    process.stderr.write(`  pins: ${valid.length} valid, ${rejected.length} rejected\n`)
    for (const r of rejected) process.stderr.write(`    skipped: ${r.reason}\n`)
  } catch (e) {
    process.stderr.write(`  pins FAILED: ${e.message}\n`)
  }

  // Pass 2 — chapter summary + recap/so-far pins
  let summary = null
  let recapAnnotations = []
  try {
    const summaryPrompt = buildSummaryPrompt(book, chapter, paragraphs, priorContext)
    const raw = await runClaude(summaryPrompt, opts.model)
    const obj = extractJson(raw, 'object')
    summary = validateSummary(obj)
    process.stderr.write(`  summary: ok (${summary.motifs.length} motifs, ${summary.characters_introduced.length} new chars)\n`)
    // Emit two end-of-chapter pins anchored to the last paragraph.
    recapAnnotations = [
      {
        id: `recap-ch${String(chapterNum).padStart(2, '0')}-${Math.random().toString(36).slice(2, 7)}`,
        paragraph_id: lastPid,
        type: 'chapter-recap',
        register: 'recap',
        voice: 'scholarly',
        source: 'claude-preannotation',
        created: new Date().toISOString(),
        claude_note: summary.recap,
        motifs: summary.motifs,
        characters_introduced: summary.characters_introduced,
        open_questions: summary.open_questions,
        wiki_links: [],
        book_refs: [],
        text_span: null,
        thread: [],
      },
      {
        id: `sofar-ch${String(chapterNum).padStart(2, '0')}-${Math.random().toString(36).slice(2, 7)}`,
        paragraph_id: lastPid,
        type: 'so-far',
        register: 'so-far',
        voice: 'scholarly',
        source: 'claude-preannotation',
        created: new Date().toISOString(),
        claude_note: summary.so_far,
        motifs: summary.motifs,
        characters_introduced: summary.characters_introduced,
        open_questions: summary.open_questions,
        wiki_links: [],
        book_refs: [],
        text_span: null,
        thread: [],
      },
    ]
  } catch (e) {
    process.stderr.write(`  summary FAILED: ${e.message}\n`)
  }

  if (opts.dry) {
    process.stdout.write(JSON.stringify({ pins: validPins, summary, recapAnnotations }, null, 2) + '\n')
    return
  }

  // Save summary first so it's available even if pins write races
  if (summary) {
    const summariesNow = loadJson(summariesPath, { version: 1, book: bookSlug, chapters: [] })
    const others = (summariesNow.chapters ?? []).filter((s) => s.chapter !== chapterNum)
    others.push({
      chapter: chapterNum,
      title: chapter.title ?? null,
      created: new Date().toISOString(),
      ...summary,
    })
    others.sort((a, b) => a.chapter - b.chapter)
    saveJson(summariesPath, { version: 1, book: bookSlug, chapters: others })
  }

  // Save annotations — preserve Lee's highlights + replies, replace claude-preannotation on THIS chapter
  let annotationsFile = loadJson(annotationsPath, { version: 1, book: bookSlug, annotations: [] })
  const prefix = chapterPrefix(chapterNum)
  const preserved = annotationsFile.annotations.filter((a) => {
    if (!a.paragraph_id?.startsWith(prefix)) return true
    if (a.source === 'lee' || a.type === 'highlight') return true
    if (a.source === 'claude-reply') return true
    if (Array.isArray(a.thread) && a.thread.length > 0) return true
    // Drop all claude pre-annotations on this chapter (including old recap/so-far pins).
    return false
  })
  const next = [...preserved, ...validPins, ...recapAnnotations]
  annotationsFile.annotations = next
  saveJson(annotationsPath, annotationsFile)
  process.stderr.write(`  wrote ${validPins.length} pins + ${recapAnnotations.length} recap pins to annotations.json (preserved ${preserved.length})\n`)
}

async function main() {
  const args = parseArgs(process.argv)
  if (!args.book) {
    console.error('usage: preannotate-chapter.mjs --book <slug> [--chapter <n> | --all] [--replace] [--dry]')
    process.exit(1)
  }
  const bookDir = join(READING_ROOT, args.book)
  const manifest = loadJson(join(bookDir, 'manifest.json'))
  if (!manifest) {
    console.error(`manifest not found at ${bookDir}/manifest.json`)
    process.exit(1)
  }
  const chapters = args.all
    ? manifest.chapters.map((c) => c.number)
    : args.chapter != null
      ? [args.chapter]
      : null
  if (!chapters) {
    console.error('must supply --chapter <n> or --all')
    process.exit(1)
  }
  // Stop-after-N-consecutive-failures guard. The Claude CLI returns
  // exit 1 with empty stderr when the 5-hour session quota is exhausted;
  // without this guard a long --all run burns through every remaining
  // chapter trying the same doomed request. Three strikes = halt.
  let consecutiveFails = 0
  for (const n of chapters) {
    let chapterFailed = false
    try {
      const before = fileAnnotationsCountFor(args.book, n)
      await preannotateChapter(args.book, n, args)
      const after = fileAnnotationsCountFor(args.book, n)
      if (after <= before) {
        chapterFailed = true
      }
    } catch (e) {
      chapterFailed = true
      console.error(`ch ${n} failed: ${e.message}`)
    }
    if (chapterFailed) {
      consecutiveFails += 1
      if (consecutiveFails >= 3) {
        console.error(`\n✗ Halting: ${consecutiveFails} consecutive chapter failures. Likely a Claude CLI session quota or auth issue.`)
        console.error(`   Last chapter attempted: ${n}.`)
        console.error(`   Resume later with: --book ${args.book} --all${args.replace ? ' --replace' : ''}`)
        process.exit(2)
      }
    } else {
      consecutiveFails = 0
    }
  }
}

/** Count annotations in annotations.json for a given chapter. Used by
 * the consecutive-failure guard to detect chapters that went through
 * but wrote zero new pins (summary + pins both failed). */
function fileAnnotationsCountFor(bookSlug, chapterNum) {
  try {
    const path = join(READING_ROOT, bookSlug, 'annotations.json')
    const raw = readFileSync(path, 'utf8')
    const j = JSON.parse(raw)
    const prefix = chapterPrefix(chapterNum)
    return (j.annotations ?? []).filter((a) => a?.paragraph_id?.startsWith(prefix)).length
  } catch {
    return 0
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
