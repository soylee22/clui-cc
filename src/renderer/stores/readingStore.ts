import { create } from 'zustand'

/**
 * Reading-mode state for the Marginalia experience.
 * Step 3 scope: book list, active book, current chapter, scroll bookmark.
 * Annotations / threads arrive in Step 4+; keep the shape additive.
 */

export interface BookSummary {
  slug: string
  title: string
  author: string
}

export interface ChapterManifestEntry {
  number: number
  title: string
  file: string
  paragraph_count: number
  first_pid: string | null
  last_pid: string | null
}

export interface BookMeta {
  slug: string
  title: string
  author: string
  source_epub?: string
  wiki_reference?: string
  generated?: string
}

export interface Manifest {
  slug: string
  title: string
  author: string
  generated: string
  chapters: ChapterManifestEntry[]
}

export type VoiceRegister = 'scholarly' | 'socratic' | 'embodied-alden' | 'embodied-ammous'

export type MarginRegister = 'chatty' | 'scholarly' | 'corrective'

export interface AnnotationThreadTurn {
  role: 'lee' | 'claude'
  ts: string
  text: string
}

export interface Annotation {
  id: string
  paragraph_id: string
  type: 'margin-pin' | 'highlight' | 'resonance'
  register: MarginRegister
  voice: VoiceRegister
  source: 'claude-preannotation' | 'lee' | 'claude-reply'
  created: string
  claude_note?: string
  wiki_links?: string[]
  /**
   * Intra-book cross-references — clickable pointers to other parts of the
   * same book. Each entry is either a full paragraph ID like `ch-05-012` or
   * a chapter shorthand like `ch-02`.
   */
  book_refs?: string[]
  text_span?: { start: number; end: number; excerpt: string }
  note?: string
  thread?: AnnotationThreadTurn[]
  echo_targets?: Array<{ source: string; chapter?: string; paragraph_id?: string; page?: string; anchor?: string; agreement?: 'full' | 'partial' | 'contradiction' | 'corrective' }>
}

export interface AnnotationsFile {
  version: number
  book: string
  annotations: Annotation[]
}

interface ReadingState {
  // ─── Library ───
  books: BookSummary[]
  booksLoaded: boolean

  // ─── Active book ───
  activeSlug: string | null
  meta: BookMeta | null
  manifest: Manifest | null

  // ─── Chapter ───
  chapterNumber: number | null
  chapterMarkdown: string | null
  loadingChapter: boolean

  // ─── Bookmark (scroll position) ───
  lastPid: string | null

  // ─── Voice (for Step 5; default scholarly) ───
  voice: VoiceRegister

  // ─── Annotations ───
  annotations: Annotation[]
  activeAnnotationId: string | null

  // ─── Actions ───
  loadLibrary: () => Promise<void>
  openBook: (slug: string) => Promise<void>
  /**
   * Open a chapter. `targetPid` overrides the bookmark-restore — used by
   * navigateToRef so cross-chapter hops land on the referenced paragraph
   * instead of the reader's last scroll position.
   */
  openChapter: (number: number, targetPid?: string) => Promise<void>
  setLastPid: (pid: string) => void
  setVoice: (voice: VoiceRegister) => void
  loadAnnotations: (slug: string) => Promise<void>
  addAnnotation: (annotation: Annotation) => Promise<void>
  updateAnnotation: (id: string, patch: Partial<Annotation>) => Promise<void>
  deleteAnnotation: (id: string) => Promise<void>
  setActiveAnnotation: (id: string | null) => void
  /**
   * Navigate to a reference like `ch-05-012` or `ch-02`. Opens the chapter
   * if needed; the BookColumn's bookmark-on-load logic reads the targetPid
   * from state and scrolls there.
   */
  navigateToRef: (ref: string) => Promise<void>
}

// ─── Bookmark persistence (localStorage) ───
// Bookmark is per-book and per-device. Tracks `{chapter, pid}` so a re-open
// returns the reader to the exact paragraph they left on.
interface Bookmark { chapter: number; pid: string }
const bookmarkKey = (slug: string) => `clui-reading-bookmark:${slug}`
function loadBookmark(slug: string): Bookmark | null {
  try {
    const raw = localStorage.getItem(bookmarkKey(slug))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Bookmark
    if (typeof parsed?.chapter === 'number' && typeof parsed?.pid === 'string') return parsed
  } catch {}
  return null
}
function saveBookmark(slug: string, bm: Bookmark): void {
  try { localStorage.setItem(bookmarkKey(slug), JSON.stringify(bm)) } catch {}
}

/**
 * Debounced save of annotations to disk — avoids a write per keystroke when
 * a user is editing a note. 250 ms window is short enough to feel immediate
 * and long enough to coalesce quick edits.
 */
let saveTimer: ReturnType<typeof setTimeout> | null = null
function flushAnnotations(slug: string, annotations: Annotation[]) {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    void window.clui.readingSaveAnnotations(slug, {
      version: 1,
      book: slug,
      annotations: annotations as unknown as Array<Record<string, unknown>>,
    })
    saveTimer = null
  }, 250)
}

export const useReadingStore = create<ReadingState>((set, get) => ({
  books: [],
  booksLoaded: false,
  activeSlug: null,
  meta: null,
  manifest: null,
  chapterNumber: null,
  chapterMarkdown: null,
  loadingChapter: false,
  lastPid: null,
  voice: 'scholarly',
  annotations: [],
  activeAnnotationId: null,

  loadLibrary: async () => {
    const books = await window.clui.readingListBooks()
    set({ books, booksLoaded: true })
  },

  openBook: async (slug) => {
    const { book, manifest } = await window.clui.readingLoadBook(slug)
    const manifestTyped = manifest as unknown as Manifest
    set({
      activeSlug: slug,
      meta: book as unknown as BookMeta,
      manifest: manifestTyped,
      chapterNumber: null,
      chapterMarkdown: null,
      lastPid: null,
      annotations: [],
      activeAnnotationId: null,
    })
    void window.clui.readingAppendSession(slug, { event: 'open-book' })
    await get().loadAnnotations(slug)
    const bookmark = loadBookmark(slug)
    const target = bookmark?.chapter ?? manifestTyped.chapters[0]?.number
    if (target != null) await get().openChapter(target)
  },

  openChapter: async (number, targetPid) => {
    const { activeSlug, manifest } = get()
    if (!activeSlug || !manifest) return
    const chapter = manifest.chapters.find((c) => c.number === number)
    if (!chapter) return
    set({ loadingChapter: true })
    const md = await window.clui.readingLoadChapter(activeSlug, chapter.file)
    const bookmark = loadBookmark(activeSlug)
    const resumePid =
      targetPid ??
      (bookmark && bookmark.chapter === number ? bookmark.pid : chapter.first_pid)
    set({
      chapterNumber: number,
      chapterMarkdown: md,
      loadingChapter: false,
      lastPid: resumePid,
    })
    void window.clui.readingAppendSession(activeSlug, { event: 'open-chapter', chapter: number })
  },

  setLastPid: (pid) => {
    const prev = get().lastPid
    if (prev === pid) return
    set({ lastPid: pid })
    const { activeSlug, chapterNumber } = get()
    if (activeSlug && chapterNumber != null) {
      saveBookmark(activeSlug, { chapter: chapterNumber, pid })
      void window.clui.readingAppendSession(activeSlug, {
        event: 'scroll',
        chapter: chapterNumber,
        pid,
      })
    }
  },

  setVoice: (voice) => set({ voice }),

  loadAnnotations: async (slug) => {
    try {
      const data = await window.clui.readingLoadAnnotations(slug)
      set({ annotations: (data.annotations as unknown as Annotation[]) ?? [] })
    } catch {
      set({ annotations: [] })
    }
  },

  addAnnotation: async (annotation) => {
    const { activeSlug, annotations } = get()
    if (!activeSlug) return
    const next = [...annotations, annotation]
    set({ annotations: next })
    flushAnnotations(activeSlug, next)
  },

  updateAnnotation: async (id, patch) => {
    const { activeSlug, annotations } = get()
    if (!activeSlug) return
    const next = annotations.map((a) => (a.id === id ? { ...a, ...patch } : a))
    set({ annotations: next })
    flushAnnotations(activeSlug, next)
  },

  deleteAnnotation: async (id) => {
    const { activeSlug, annotations } = get()
    if (!activeSlug) return
    const next = annotations.filter((a) => a.id !== id)
    set({ annotations: next, activeAnnotationId: get().activeAnnotationId === id ? null : get().activeAnnotationId })
    flushAnnotations(activeSlug, next)
  },

  setActiveAnnotation: (id) => set({ activeAnnotationId: id }),

  navigateToRef: async (ref) => {
    const { manifest, chapterNumber, activeSlug } = get()
    if (!manifest || !activeSlug) return
    const chMatch = ref.match(/^ch-(\d+)/)
    if (!chMatch) return
    const targetChapter = parseInt(chMatch[1], 10)
    const pidMatch = ref.match(/^(ch-\d+-\d+)$/)
    const targetPid = pidMatch ? pidMatch[1] : null

    // If navigating within the current chapter, scroll directly.
    if (chapterNumber === targetChapter && targetPid) {
      const el = document.querySelector<HTMLElement>(`[data-pid="${targetPid}"]`)
      if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' })
      return
    }

    // Cross-chapter: pass the target pid explicitly so openChapter does not
    // fall back to the localStorage bookmark for this hop.
    await get().openChapter(targetChapter, targetPid ?? undefined)
  },
}))
