/**
 * Reading-mode (Marginalia) main-process file access.
 *
 * All IO is confined to `~/SecondBrain/reading/` — path traversal is blocked
 * by resolving every incoming path against the root and rejecting anything
 * that escapes it.
 */

import { readdirSync, readFileSync, writeFileSync, existsSync, appendFileSync, mkdirSync, renameSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { homedir } from 'node:os'

const READING_ROOT = resolve(join(homedir(), 'SecondBrain', 'reading'))

function ensureSafe(candidate: string): string {
  const abs = resolve(candidate)
  const root = READING_ROOT + sep
  if (abs !== READING_ROOT && !abs.startsWith(root)) {
    throw new Error(`Path escape blocked: ${candidate}`)
  }
  return abs
}

export interface BookSummary {
  slug: string
  title: string
  author: string
}

/** A library entry — a book summary enriched with reading progress
 * computed from sessions.log + annotations.json + manifest. */
export interface BookLibraryEntry extends BookSummary {
  totalChapters: number
  visitedChapters: number
  furthestChapter: number | null
  lastChapter: number | null
  lastPid: string | null
  lastOpenedAt: string | null
  annotationCount: number
  highlightCount: number
  threadCount: number
  totalReadingSeconds: number
}

export interface BookPayload {
  slug: string
  book: Record<string, unknown>
  manifest: Record<string, unknown>
}

export function listBooks(): BookSummary[] {
  if (!existsSync(READING_ROOT)) return []
  const out: BookSummary[] = []
  for (const entry of readdirSync(READING_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const bookJsonPath = ensureSafe(join(READING_ROOT, entry.name, 'book.json'))
    if (!existsSync(bookJsonPath)) continue
    try {
      const parsed = JSON.parse(readFileSync(bookJsonPath, 'utf8')) as BookSummary
      out.push({ slug: parsed.slug, title: parsed.title, author: parsed.author })
    } catch {
      // Skip malformed book.json — surface via console for debugging.
      console.warn(`reading: malformed ${bookJsonPath}`)
    }
  }
  return out
}

/** Read sessions.log into a flat array of events, tolerating missing
 * or malformed lines. */
function loadSessionEvents(dir: string): Array<{ ts: string } & Record<string, unknown>> {
  const path = join(dir, 'sessions.log')
  if (!existsSync(path)) return []
  const out: Array<{ ts: string } & Record<string, unknown>> = []
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const parsed = JSON.parse(line)
      if (parsed && typeof parsed.ts === 'string') out.push(parsed)
    } catch {}
  }
  return out
}

/** Estimate reading time in seconds from sessions.log. Heuristic: any
 * two consecutive events for the same book less than 15 minutes apart
 * are treated as active reading time. Longer gaps mean the reader
 * walked away. */
function estimateReadingSeconds(events: Array<{ ts: string }>): number {
  const IDLE_CUTOFF_MS = 15 * 60 * 1000
  let total = 0
  for (let i = 1; i < events.length; i++) {
    const prev = Date.parse(events[i - 1].ts)
    const curr = Date.parse(events[i].ts)
    if (Number.isFinite(prev) && Number.isFinite(curr)) {
      const delta = curr - prev
      if (delta > 0 && delta < IDLE_CUTOFF_MS) total += delta
    }
  }
  return Math.round(total / 1000)
}

export function listBooksWithProgress(): BookLibraryEntry[] {
  const summaries = listBooks()
  const out: BookLibraryEntry[] = []
  for (const s of summaries) {
    const dir = ensureSafe(join(READING_ROOT, s.slug))
    let manifestChapters: Array<{ number: number }> = []
    try {
      const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
      if (Array.isArray(manifest?.chapters)) manifestChapters = manifest.chapters
    } catch {}
    const anns = loadAnnotations(s.slug).annotations
    const events = loadSessionEvents(dir)
    const chapterOpens = events.filter((e) => e.event === 'open-chapter' && typeof e.chapter === 'number')
    const visited = new Set<number>()
    let furthest: number | null = null
    let lastChapter: number | null = null
    let lastPid: string | null = null
    let lastOpenedAt: string | null = null
    for (const e of chapterOpens) {
      const n = e.chapter as number
      visited.add(n)
      if (furthest == null || n > furthest) furthest = n
      lastChapter = n
      lastOpenedAt = e.ts
    }
    // Fall back to last open-book event if no chapters have been opened yet.
    if (!lastOpenedAt) {
      for (const e of events) {
        if (e.event === 'open-book') lastOpenedAt = e.ts
      }
    }
    // Pull the last scroll pid, if any, for "resume exactly where Lee left off".
    for (const e of events) {
      if (e.event === 'scroll' && typeof e.pid === 'string') lastPid = e.pid as string
    }
    const highlightCount = anns.filter((a: any) => a.type === 'highlight' || a.source === 'lee').length
    const threadCount = anns.filter((a: any) => Array.isArray(a.thread) && a.thread.length > 0).length
    out.push({
      ...s,
      totalChapters: manifestChapters.length,
      visitedChapters: visited.size,
      furthestChapter: furthest,
      lastChapter,
      lastPid,
      lastOpenedAt,
      annotationCount: anns.length,
      highlightCount,
      threadCount,
      totalReadingSeconds: estimateReadingSeconds(events),
    })
  }
  // Sort: most recently opened first, never-opened at the end.
  out.sort((a, b) => {
    if (a.lastOpenedAt && !b.lastOpenedAt) return -1
    if (!a.lastOpenedAt && b.lastOpenedAt) return 1
    if (a.lastOpenedAt && b.lastOpenedAt) return b.lastOpenedAt.localeCompare(a.lastOpenedAt)
    return a.title.localeCompare(b.title)
  })
  return out
}

export function loadBook(slug: string): BookPayload {
  if (!/^[a-z0-9-]+$/i.test(slug)) throw new Error(`Invalid slug: ${slug}`)
  const dir = ensureSafe(join(READING_ROOT, slug))
  const book = JSON.parse(readFileSync(join(dir, 'book.json'), 'utf8'))
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  return { slug, book, manifest }
}

export function loadChapter(slug: string, file: string): string {
  if (!/^[a-z0-9-]+$/i.test(slug)) throw new Error(`Invalid slug: ${slug}`)
  if (!/^chapters\/[a-z0-9-]+\.md$/i.test(file)) throw new Error(`Invalid chapter file: ${file}`)
  const path = ensureSafe(join(READING_ROOT, slug, file))
  return readFileSync(path, 'utf8')
}

export function appendSession(slug: string, entry: Record<string, unknown>): void {
  if (!/^[a-z0-9-]+$/i.test(slug)) throw new Error(`Invalid slug: ${slug}`)
  const dir = ensureSafe(join(READING_ROOT, slug))
  mkdirSync(dir, { recursive: true })
  const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n'
  appendFileSync(join(dir, 'sessions.log'), line, 'utf8')
}

export interface AnnotationsFile {
  version: number
  book: string
  annotations: Array<Record<string, unknown>>
}

export function loadAnnotations(slug: string): AnnotationsFile {
  if (!/^[a-z0-9-]+$/i.test(slug)) throw new Error(`Invalid slug: ${slug}`)
  const path = ensureSafe(join(READING_ROOT, slug, 'annotations.json'))
  if (!existsSync(path)) return { version: 1, book: slug, annotations: [] }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    if (Array.isArray(parsed?.annotations)) return parsed as AnnotationsFile
  } catch {}
  return { version: 1, book: slug, annotations: [] }
}

/**
 * Atomic write with merge semantics.
 *
 * The renderer owns its in-memory annotations snapshot but external
 * writers (preannotate-chapter.mjs, and in future book-to-reading
 * background runs) can modify annotations.json while the reading
 * window is open. A naive overwrite loses those external writes.
 *
 * Rule: renderer's snapshot is authoritative for annotations that
 * exist in both places (so edits/deletes propagate correctly), but
 * any annotation on disk that the renderer doesn't know about AND
 * that was created AFTER the renderer loaded is preserved.
 *
 * `loadedAt` is the ISO timestamp the renderer captured on load; any
 * disk annotation with `created > loadedAt` is treated as a fresh
 * external write and preserved.
 */
export function saveAnnotations(slug: string, data: AnnotationsFile, loadedAt?: string): void {
  if (!/^[a-z0-9-]+$/i.test(slug)) throw new Error(`Invalid slug: ${slug}`)
  const dir = ensureSafe(join(READING_ROOT, slug))
  mkdirSync(dir, { recursive: true })
  const target = join(dir, 'annotations.json')

  let merged: AnnotationsFile = data
  if (existsSync(target) && loadedAt) {
    try {
      const disk = JSON.parse(readFileSync(target, 'utf8')) as AnnotationsFile
      if (Array.isArray(disk.annotations)) {
        const rendererIds = new Set(data.annotations.map((a: any) => a?.id).filter(Boolean))
        const freshExternal = disk.annotations.filter((a: any) => {
          if (!a || typeof a !== 'object') return false
          if (!a.id || rendererIds.has(a.id)) return false
          const created = typeof a.created === 'string' ? a.created : ''
          return created > loadedAt
        })
        if (freshExternal.length > 0) {
          merged = { ...data, annotations: [...data.annotations, ...freshExternal] }
        }
      }
    } catch {
      // If disk is malformed, just write the renderer snapshot — better to
      // lose some external state than to refuse the save outright.
    }
  }

  const tmp = target + '.tmp'
  writeFileSync(tmp, JSON.stringify(merged, null, 2) + '\n', 'utf8')
  renameSync(tmp, target)
}

/** Recursively delete a book's reading directory. Double-guarded by
 * the slug regex AND the path-traversal check so nothing outside
 * ~/SecondBrain/reading/ can be touched even if an attacker forged a
 * slug through the renderer. */
export interface ChapterSummary {
  chapter: number
  title: string | null
  recap: string
  so_far: string
  motifs: string[]
  characters_introduced: string[]
  open_questions: string[]
  created: string
}

export interface SummariesFile {
  version: number
  book: string
  chapters: ChapterSummary[]
}

/** Load chapter summaries if present. Empty file if not. */
export function loadSummaries(slug: string): SummariesFile {
  if (!/^[a-z0-9-]+$/i.test(slug)) throw new Error(`Invalid slug: ${slug}`)
  const path = ensureSafe(join(READING_ROOT, slug, 'summaries.json'))
  if (!existsSync(path)) return { version: 1, book: slug, chapters: [] }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    if (Array.isArray(parsed?.chapters)) return parsed as SummariesFile
  } catch {}
  return { version: 1, book: slug, chapters: [] }
}

export function deleteBook(slug: string): void {
  if (!/^[a-z0-9-]+$/i.test(slug)) throw new Error(`Invalid slug: ${slug}`)
  const dir = ensureSafe(join(READING_ROOT, slug))
  if (dir === READING_ROOT) throw new Error('refusing to delete reading root')
  if (!existsSync(dir)) return
  const { rmSync } = require('node:fs') as typeof import('node:fs')
  rmSync(dir, { recursive: true, force: true })
}
