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

export interface AddBookFlowState {
  isOpen: boolean
  stage: 'idle' | 'picking' | 'form' | 'converting' | 'splitting' | 'split_complete' | 'annotating' | 'ready' | 'failed'
  message: string
  current: number
  total: number
  error: string | null
  epubPath: string | null
  titleDraft: string
  authorDraft: string
  slugDraft: string
  /** Epoch ms when the pipeline started (post-form submit), used for
   * elapsed + ETA computation. */
  startedAt: number | null
  /** Epoch ms when the annotate stage started — better ETA base. */
  annotateStartedAt: number | null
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

export type MarginRegister = 'chatty' | 'scholarly' | 'corrective' | 'recap' | 'so-far'

export interface AnnotationThreadTurn {
  role: 'lee' | 'claude'
  ts: string
  text: string
}

export interface Annotation {
  id: string
  paragraph_id: string
  type: 'margin-pin' | 'highlight' | 'resonance' | 'chapter-recap' | 'so-far'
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
  text_span?: { start: number; end: number; excerpt: string } | null
  note?: string
  thread?: AnnotationThreadTurn[]
  /** Attached by chapter-recap / so-far pins — structured lists the
   * card renders as chips beneath the main note. */
  motifs?: string[]
  characters_introduced?: string[]
  open_questions?: string[]
  echo_targets?: Array<{ source: string; chapter?: string; paragraph_id?: string; page?: string; anchor?: string; agreement?: 'full' | 'partial' | 'contradiction' | 'corrective' }>
}

export interface AnnotationsFile {
  version: number
  book: string
  annotations: Annotation[]
}

interface DialogueState {
  /** Tab id for the reading-mode Claude subprocess. Null until
   * `initDialogueTab` is called on reading window open. */
  tabId: string | null
  /** Annotation id of the in-flight reply, or null if none running.
   * Routes streaming text_chunk events to the right thread turn. */
  pendingAnnotationId: string | null
  /** Rolling request id for the active submit — used for cancellation. */
  pendingRequestId: string | null
}

interface ReadingState {
  // ─── Library ───
  books: BookSummary[]
  booksLoaded: boolean
  library: BookLibraryEntry[]
  /** True while an add-book pipeline is running (covers the modal +
   * loading screen). */
  addBook: AddBookFlowState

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
  /** ISO timestamp when the current book's annotations were loaded
   * from disk. Passed on every save so main-process saveAnnotations
   * can merge in any external writes (e.g. background pre-annotation
   * runs) that landed after this point, instead of clobbering them. */
  annotationsLoadedAt: string | null
  activeAnnotationId: string | null

  // ─── Live Claude dialogue (Step 5) ───
  dialogue: DialogueState
  /** In-flight streaming reply text, keyed by annotation id. Kept
   * in-memory only (not flushed to annotations.json) until the run
   * completes; on task_complete the buffered text is committed to
   * `annotation.thread` and the key is deleted. */
  streamingReplies: Record<string, string>
  /** Event-bus diagnostics surfaced in the header so we can tell at a
   * glance whether broadcasts are reaching this window. */
  dialogueDebug: { eventsSeen: number; lastEventType: string; lastTabId: string; matchedPending: number }

  // ─── Autosave ───
  /** ISO timestamp of the last successful distil-to-wiki, or null. */
  lastSavedAt: string | null
  /** True while a distil is in flight. */
  savingNow: boolean

  // ─── Actions ───
  loadLibrary: () => Promise<void>
  reloadLibrary: () => Promise<void>
  closeBook: () => void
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

  // ─── Dialogue actions ───
  initDialogueTab: () => Promise<void>
  replyToAnnotation: (annotationId: string, text: string) => Promise<void>
  finalizePendingReply: (errored?: boolean) => Promise<void>
  cancelPendingReply: () => Promise<void>

  // ─── Add-book flow ───
  startAddBook: () => Promise<void>
  cancelAddBook: () => void
  setAddBookField: (field: 'titleDraft' | 'authorDraft' | 'slugDraft', value: string) => void
  submitAddBook: () => Promise<void>
  applyAddBookProgress: (evt: { stage: string; message?: string; current?: number; total?: number; error?: string }) => void
  distilToWiki: () => Promise<{ ok: boolean; path?: string; error?: string }>
  deleteBookFromLibrary: (slug: string) => Promise<{ ok: boolean; error?: string }>
}

// ─── Reading-mode Claude project path ───
// The dialogue tab is anchored at ~/SecondBrain so Claude can reach the
// wiki for [[entity]] cross-references. Falls back to clui.start().projectPath.
async function resolveReadingProjectPath(): Promise<string> {
  try {
    const { projectPath } = await window.clui.start()
    return projectPath
  } catch {
    return ''
  }
}

/** The system prompt injected into the reading dialogue tab. Sets Claude
 * up as the margin annotator with full chapter + prior-chapter memory so
 * he can engage with wider context when Lee replies. */
function buildReadingSystemPrompt(
  meta: BookMeta | null,
  chapterTitle: string,
  chapterNumber: number | null,
  fullChapterMarkdown: string | null,
  priorSummaries: Array<{ chapter: number; title: string | null; recap: string; so_far: string; motifs: string[] }>,
): string {
  const bookTitle = meta?.title ?? 'this book'
  const author = meta?.author ?? 'the author'
  const wikiRef = meta?.wiki_reference ?? ''

  const priorBlock = priorSummaries.length > 0
    ? [
        'PRIOR CHAPTER MEMORY (what Lee has already read):',
        ...priorSummaries
          .filter((s) => chapterNumber == null || s.chapter < chapterNumber)
          .sort((a, b) => a.chapter - b.chapter)
          .map((s) => `  Ch ${s.chapter}${s.title ? ` — ${s.title}` : ''}: ${s.recap}${s.motifs?.length ? `\n    Motifs: ${s.motifs.join('; ')}` : ''}`),
      ].join('\n')
    : ''

  const chapterBlock = fullChapterMarkdown
    ? `CURRENT CHAPTER (full text — you have access to every paragraph so you can engage with the wider arc, not just the one Lee pointed at):\n\n${fullChapterMarkdown.slice(0, 12000)}`
    : ''

  return [
    `You are Lee's margin companion for "${bookTitle}" by ${author}.`,
    `Currently reading: Chapter ${chapterNumber ?? '?'} — ${chapterTitle}.`,
    wikiRef ? `Book wiki entry: ${wikiRef}. You can reach other SecondBrain wiki pages for cross-references.` : '',
    '',
    priorBlock,
    '',
    chapterBlock,
    '',
    `Lee is replying to ONE annotation of yours. Use the wider context above to engage properly — don't pretend you only see the one paragraph. Respond in the same REGISTER you wrote the annotation in:`,
    `- CHATTY (plum): informal, gut-reactive, like texting a friend.`,
    `- SCHOLARLY (ink blue): precise, analytical, cross-reference-aware.`,
    `- CORRECTIVE (scarlet): substantive pushback.`,
    `- RECAP / SO-FAR: if the reply is on a chapter-recap or so-far card, hold to neutral summary voice — Lee's asking about the plot state, not your opinion.`,
    '',
    `Rules:`,
    `1. 30-120 words. Margin, not essay.`,
    `2. British English. No markdown headings, lists of >3 items. Inline emphasis OK.`,
    `3. Anchor to the specific clause but use prior chapters + full chapter context freely. "The shadow motif returns here" is great when true; "this echoes ch 3" only when genuinely true.`,
    `4. Wiki citations in [[entity-slug]] format; cross-refs to other parts of the book in (ch-NN) or (ch-NN-NNN).`,
    `5. No introductions, no sign-offs. Already in conversation.`,
    `6. Never Task/Agent tool — answer directly.`,
    `7. **First person only.** "I think", "my hunch is". NEVER "your view", "you think X", or attribute opinions to Lee. He tells you what HE thinks; you tell him what YOU think.`,
    `8. No spoilers. You haven't read past the current chapter — don't invent what comes later.`,
  ].filter(Boolean).join('\n')
}

function buildReplyUserPrompt(ann: Annotation, paragraphText: string, leeReply: string, priorThread: AnnotationThreadTurn[]): string {
  const priorExchange = priorThread
    .map((t) => `**${t.role === 'lee' ? 'Lee' : 'You'}:** ${t.text}`)
    .join('\n\n')
  const paragraphBit = paragraphText ? `\nFull paragraph (for context):\n> ${paragraphText.replace(/\n+/g, ' ')}\n` : ''
  const register = ann.register ?? 'scholarly'

  // Lee-initiated highlight (no Claude annotation yet): he highlighted a
  // clause and is asking you to engage with it. Different prompt shape.
  if (ann.type === 'highlight' || ann.source === 'lee') {
    return [
      `Lee highlighted a clause in the book and is starting a margin thread with you about it.`,
      `Paragraph id: ${ann.paragraph_id}`,
      ``,
      `The clause Lee highlighted:`,
      `> ${ann.text_span?.excerpt ?? '(no excerpt)'}`,
      paragraphBit,
      priorExchange ? `\nPrior reply thread:\n${priorExchange}\n` : '',
      `Lee's question or thought:`,
      `> ${leeReply}`,
      ``,
      `Respond in a scholarly register unless Lee's tone makes another register clearly more appropriate. 30-120 words. Engage directly with what Lee asked and with the specific clause — don't drift into generic book themes.`,
    ].filter(Boolean).join('\n')
  }

  // Claude-initiated margin pin: Lee is replying to your prior annotation.
  return [
    `Annotation register: ${register.toUpperCase()}`,
    `Paragraph id: ${ann.paragraph_id}`,
    ``,
    `The clause you annotated:`,
    `> ${ann.text_span?.excerpt ?? '(no excerpt)'}`,
    ``,
    `Your original margin note:`,
    `> ${ann.claude_note ?? ann.note ?? ''}`,
    paragraphBit,
    priorExchange ? `\nPrior reply thread:\n${priorExchange}\n` : '',
    `Lee's new reply:`,
    `> ${leeReply}`,
    ``,
    `Respond in-character for the ${register} register. 30-120 words.`,
  ].filter(Boolean).join('\n')
}

function paragraphTextFromMarkdown(md: string, pid: string): string {
  const parts = md.split(/<!--\s*pid:([^\s]+)\s*-->/)
  for (let i = 1; i < parts.length; i += 2) {
    if (parts[i] === pid) {
      const body = (parts[i + 1] ?? '').trim()
      return body
        .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .replace(/_([^_]+)_/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/^#+\s*/gm, '')
        .trim()
    }
  }
  return ''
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
function flushAnnotations(slug: string, annotations: Annotation[], loadedAt: string | null) {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    void window.clui.readingSaveAnnotations(slug, {
      version: 1,
      book: slug,
      annotations: annotations as unknown as Array<Record<string, unknown>>,
    }, loadedAt ?? undefined)
    saveTimer = null
  }, 250)
}

export const useReadingStore = create<ReadingState>((set, get) => ({
  books: [],
  booksLoaded: false,
  library: [],
  addBook: {
    isOpen: false,
    stage: 'idle',
    message: '',
    current: 0,
    total: 0,
    error: null,
    epubPath: null,
    titleDraft: '',
    authorDraft: '',
    slugDraft: '',
    startedAt: null,
    annotateStartedAt: null,
  },
  activeSlug: null,
  meta: null,
  manifest: null,
  chapterNumber: null,
  chapterMarkdown: null,
  loadingChapter: false,
  lastPid: null,
  voice: 'scholarly',
  annotations: [],
  annotationsLoadedAt: null,
  activeAnnotationId: null,
  dialogue: { tabId: null, pendingAnnotationId: null, pendingRequestId: null },
  streamingReplies: {},
  dialogueDebug: { eventsSeen: 0, lastEventType: '-', lastTabId: '-', matchedPending: 0 },
  lastSavedAt: null,
  savingNow: false,

  loadLibrary: async () => {
    const [books, library] = await Promise.all([
      window.clui.readingListBooks(),
      window.clui.readingLibrary(),
    ])
    set({ books, library, booksLoaded: true })
  },

  reloadLibrary: async () => {
    try {
      const library = await window.clui.readingLibrary()
      set({ library })
    } catch {}
  },

  closeBook: () => {
    // Fire a final distil before wiping the active book so this session's
    // last thoughts make it to the wiki even without the 3-min autosave tick.
    void get().distilToWiki()
    set({
      activeSlug: null,
      meta: null,
      manifest: null,
      chapterNumber: null,
      chapterMarkdown: null,
      lastPid: null,
      annotations: [],
      activeAnnotationId: null,
    })
    // Refresh library so recent-open stats are live.
    void get().reloadLibrary()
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
    // Refresh annotations from disk on every chapter open so background
    // pre-annotation runs (landing mid-read) show up without a full reload.
    void get().loadAnnotations(activeSlug)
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
      set({
        annotations: (data.annotations as unknown as Annotation[]) ?? [],
        annotationsLoadedAt: new Date().toISOString(),
      })
    } catch {
      set({ annotations: [], annotationsLoadedAt: new Date().toISOString() })
    }
  },

  addAnnotation: async (annotation) => {
    const { activeSlug, annotations, annotationsLoadedAt } = get()
    if (!activeSlug) return
    const next = [...annotations, annotation]
    set({ annotations: next })
    flushAnnotations(activeSlug, next, annotationsLoadedAt)
  },

  updateAnnotation: async (id, patch) => {
    const { activeSlug, annotations, annotationsLoadedAt } = get()
    if (!activeSlug) return
    const next = annotations.map((a) => (a.id === id ? { ...a, ...patch } : a))
    set({ annotations: next })
    flushAnnotations(activeSlug, next, annotationsLoadedAt)
  },

  deleteAnnotation: async (id) => {
    const { activeSlug, annotations, annotationsLoadedAt } = get()
    if (!activeSlug) return
    const next = annotations.filter((a) => a.id !== id)
    set({ annotations: next, activeAnnotationId: get().activeAnnotationId === id ? null : get().activeAnnotationId })
    flushAnnotations(activeSlug, next, annotationsLoadedAt)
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

  // ─── Dialogue (Step 5 — live Claude reply in the margin) ───────

  initDialogueTab: async () => {
    if (get().dialogue.tabId) return
    try {
      const { tabId } = await window.clui.createTab()
      // DO NOT call initSession here. initSession warms the tab at
      // process.cwd() (~/SecondBrain/clui-cc in dev), which stamps the
      // tab's claudeSessionId against that project path. Our first real
      // reply runs at ~/SecondBrain, so Claude's `--resume <sessionId>`
      // would look in the wrong directory and fail with "No conversation
      // found". Let the first prompt create the session in the right
      // project path instead.
      set((s) => ({ dialogue: { ...s.dialogue, tabId } }))
    } catch (e) {
      console.error('reading: initDialogueTab failed', e)
    }
  },

  replyToAnnotation: async (id, text) => {
    const trimmed = text.trim()
    if (!trimmed) return
    const state = get()
    if (state.dialogue.pendingAnnotationId) {
      return
    }
    if (!state.dialogue.tabId) await get().initDialogueTab()
    const tabId = get().dialogue.tabId
    if (!tabId) return

    const ann = state.annotations.find((a) => a.id === id)
    if (!ann) return

    const chapterTitle = state.manifest?.chapters.find((c) => c.number === state.chapterNumber)?.title ?? ''
    const paragraphText = state.chapterMarkdown ? paragraphTextFromMarkdown(state.chapterMarkdown, ann.paragraph_id) : ''
    const priorThread = ann.thread ?? []

    // Load prior-chapter summaries for cross-chapter context in the system prompt.
    let priorSummaries: Array<{ chapter: number; title: string | null; recap: string; so_far: string; motifs: string[] }> = []
    if (state.activeSlug) {
      try {
        const file = await window.clui.readingLoadSummaries(state.activeSlug)
        priorSummaries = (file.chapters ?? []).map((c) => ({
          chapter: c.chapter,
          title: c.title ?? null,
          recap: c.recap ?? '',
          so_far: c.so_far ?? '',
          motifs: Array.isArray(c.motifs) ? c.motifs : [],
        }))
      } catch {}
    }

    const leeTurn: AnnotationThreadTurn = { role: 'lee', ts: new Date().toISOString(), text: trimmed }
    const claudePlaceholder: AnnotationThreadTurn = { role: 'claude', ts: new Date().toISOString(), text: '' }
    await get().updateAnnotation(id, { thread: [...priorThread, leeTurn, claudePlaceholder] })

    const requestId = `reply-${id}-${Date.now()}`
    set((s) => ({
      dialogue: { ...s.dialogue, pendingAnnotationId: id, pendingRequestId: requestId },
      streamingReplies: { ...s.streamingReplies, [id]: '' },
    }))

    const systemPrompt = buildReadingSystemPrompt(
      state.meta,
      chapterTitle,
      state.chapterNumber,
      state.chapterMarkdown,
      priorSummaries,
    )
    const userPrompt = buildReplyUserPrompt(ann, paragraphText, trimmed, priorThread)
    const projectPath = await resolveReadingProjectPath()

    // Watchdog: if neither text_chunk nor task_complete arrives within
    // 120s, finalize the reply as failed rather than hang forever.
    const watchdog = setTimeout(() => {
      const s = get()
      if (s.dialogue.pendingRequestId === requestId) {
        void s.finalizePendingReply(true)
      }
    }, 120_000)

    try {
      await window.clui.prompt(tabId, requestId, {
        prompt: userPrompt,
        systemPrompt,
        projectPath,
        effort: 'medium',
      })
    } catch (e) {
      console.error('reading: reply submit failed', e)
      await get().finalizePendingReply(true)
    } finally {
      clearTimeout(watchdog)
    }
  },

  finalizePendingReply: async (errored) => {
    const state = get()
    const pendingId = state.dialogue.pendingAnnotationId
    if (!pendingId) return
    const streamed = state.streamingReplies[pendingId] ?? ''
    const ann = state.annotations.find((a) => a.id === pendingId)
    if (ann && ann.thread && ann.thread.length > 0) {
      const newThread = [...ann.thread]
      const lastIdx = newThread.length - 1
      newThread[lastIdx] = {
        role: 'claude',
        ts: new Date().toISOString(),
        text: errored && !streamed ? '[reply failed — check the pill window for details]' : streamed,
      }
      // Leave `source` as-is (pre-annotation stays pre-annotation); the
      // thread turns carry their own role labels.
      await get().updateAnnotation(pendingId, { thread: newThread })
    }
    set((s) => {
      const { [pendingId]: _, ...rest } = s.streamingReplies
      return {
        dialogue: { ...s.dialogue, pendingAnnotationId: null, pendingRequestId: null },
        streamingReplies: rest,
      }
    })
  },

  cancelPendingReply: async () => {
    const requestId = get().dialogue.pendingRequestId
    if (!requestId) return
    try { await window.clui.cancel(requestId) } catch {}
    await get().finalizePendingReply(true)
  },

  // ─── Add-book flow (file pick → convert → preannotate) ─────────

  startAddBook: async () => {
    set((s) => ({ addBook: { ...s.addBook, isOpen: true, stage: 'picking', error: null } }))
    try {
      const epubPath = await window.clui.readingPickEpub()
      if (!epubPath) {
        // User cancelled the picker
        get().cancelAddBook()
        return
      }
      // Prefill title/author/slug from filename best-effort.
      const filename = epubPath.split('/').pop() ?? ''
      const nameNoExt = filename.replace(/\.epub$/i, '')
      const tidy = nameNoExt.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
      const titleDraft = tidy.replace(/\b\w/g, (c) => c.toUpperCase())
      const slugDraft = nameNoExt.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
      set((s) => ({
        addBook: {
          ...s.addBook,
          stage: 'form',
          epubPath,
          titleDraft,
          authorDraft: '',
          slugDraft,
        },
      }))
    } catch (e) {
      set((s) => ({ addBook: { ...s.addBook, stage: 'failed', error: (e as Error).message } }))
    }
  },

  cancelAddBook: () => {
    set({
      addBook: {
        isOpen: false,
        stage: 'idle',
        message: '',
        current: 0,
        total: 0,
        error: null,
        epubPath: null,
        titleDraft: '',
        authorDraft: '',
        slugDraft: '',
        startedAt: null,
        annotateStartedAt: null,
      },
    })
  },

  setAddBookField: (field, value) => {
    set((s) => ({ addBook: { ...s.addBook, [field]: value } }))
  },

  submitAddBook: async () => {
    const { addBook } = get()
    if (!addBook.epubPath || !addBook.titleDraft || !addBook.authorDraft || !addBook.slugDraft) return
    set((s) => ({ addBook: { ...s.addBook, stage: 'converting', message: 'Starting…', current: 0, total: 0, error: null, startedAt: Date.now(), annotateStartedAt: null } }))
    try {
      const result = await window.clui.readingAddBook({
        epubPath: addBook.epubPath,
        title: addBook.titleDraft.trim(),
        author: addBook.authorDraft.trim(),
        slug: addBook.slugDraft.trim(),
      })
      if (result.error) {
        set((s) => ({ addBook: { ...s.addBook, stage: 'failed', error: result.error ?? 'unknown error' } }))
        return
      }
      // Pipeline finished — refresh the library, open the new book, close the flow.
      await get().reloadLibrary()
      await get().openBook(result.slug)
      get().cancelAddBook()
    } catch (e) {
      set((s) => ({ addBook: { ...s.addBook, stage: 'failed', error: (e as Error).message } }))
    }
  },

  applyAddBookProgress: (evt) => {
    set((s) => {
      const nextStage = (evt.stage as AddBookFlowState['stage']) || s.addBook.stage
      const enteringAnnotate = s.addBook.stage !== 'annotating' && nextStage === 'annotating'
      return {
        addBook: {
          ...s.addBook,
          stage: nextStage,
          message: evt.message ?? s.addBook.message,
          current: evt.current ?? s.addBook.current,
          total: evt.total ?? s.addBook.total,
          error: evt.error ?? s.addBook.error,
          annotateStartedAt: enteringAnnotate ? Date.now() : s.addBook.annotateStartedAt,
        },
      }
    })
  },

  distilToWiki: async () => {
    const slug = get().activeSlug
    if (!slug) return { ok: false, error: 'no active book' }
    set({ savingNow: true })
    try {
      const result = await window.clui.readingDistilToWiki(slug)
      if (result.ok) set({ lastSavedAt: new Date().toISOString() })
      return result
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    } finally {
      set({ savingNow: false })
    }
  },

  deleteBookFromLibrary: async (slug) => {
    try {
      const result = await window.clui.readingDeleteBook(slug)
      if (!result.ok) return result
      // If the active book is the one being deleted, close it first.
      if (get().activeSlug === slug) {
        set({
          activeSlug: null,
          meta: null,
          manifest: null,
          chapterNumber: null,
          chapterMarkdown: null,
          lastPid: null,
          annotations: [],
          activeAnnotationId: null,
        })
      }
      await get().reloadLibrary()
      return result
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  },
}))
