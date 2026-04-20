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
 * Atomic write: serialise to a tmp file in the same directory, then rename.
 * Prevents half-written annotations.json from corrupting on crash.
 */
export function saveAnnotations(slug: string, data: AnnotationsFile): void {
  if (!/^[a-z0-9-]+$/i.test(slug)) throw new Error(`Invalid slug: ${slug}`)
  const dir = ensureSafe(join(READING_ROOT, slug))
  mkdirSync(dir, { recursive: true })
  const target = join(dir, 'annotations.json')
  const tmp = target + '.tmp'
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
  renameSync(tmp, target)
}
