import React, { useEffect, useState } from 'react'
import { useThemeStore } from './theme'
import { useReadingStore } from './stores/readingStore'
import { TocRail } from './components/reading/TocRail'
import { BookColumn } from './components/reading/BookColumn'
import { MarginaliaRail } from './components/reading/MarginaliaRail'
import { useReadingDialogue } from './components/reading/useReadingDialogue'

/** Reading-room palettes. `auto` follows the system light/dark mode
 * via the existing theme store; parchment is a warmer explicit light;
 * midnight is a forced dark regardless of system. */
type ReadingPalette = 'auto' | 'parchment' | 'midnight'
const PALETTE_SEQUENCE: ReadingPalette[] = ['auto', 'parchment', 'midnight']
const PALETTE_LABEL: Record<ReadingPalette, string> = {
  auto: 'paper',
  parchment: 'parchment',
  midnight: 'midnight',
}
const PALETTE_STORAGE_KEY = 'clui-reading-palette'

function loadPalette(): ReadingPalette {
  try {
    const v = localStorage.getItem(PALETTE_STORAGE_KEY)
    if (v === 'parchment' || v === 'midnight' || v === 'auto') return v
  } catch {}
  return 'auto'
}
function savePalette(p: ReadingPalette): void {
  try { localStorage.setItem(PALETTE_STORAGE_KEY, p) } catch {}
}

/**
 * Reading mode — third mode alongside pill `App` and `AppShell`.
 * Three columns: TOC rail (left, collapsible) · book text (centre, serif paper) · marginalia (right).
 */
export default function ReadingMode() {
  const setSystemTheme = useThemeStore((s) => s.setSystemTheme)
  const [tocCollapsed, setTocCollapsed] = useState(false)
  const [palette, setPalette] = useState<ReadingPalette>(() => loadPalette())

  // Apply palette to <html data-reading-theme="...">
  useEffect(() => {
    const html = document.documentElement
    if (palette === 'auto') html.removeAttribute('data-reading-theme')
    else html.setAttribute('data-reading-theme', palette)
    savePalette(palette)
  }, [palette])

  const cyclePalette = () => {
    const i = PALETTE_SEQUENCE.indexOf(palette)
    setPalette(PALETTE_SEQUENCE[(i + 1) % PALETTE_SEQUENCE.length])
  }

  const books = useReadingStore((s) => s.books)
  const booksLoaded = useReadingStore((s) => s.booksLoaded)
  const meta = useReadingStore((s) => s.meta)
  const manifest = useReadingStore((s) => s.manifest)
  const chapterNumber = useReadingStore((s) => s.chapterNumber)
  const voice = useReadingStore((s) => s.voice)
  const loadLibrary = useReadingStore((s) => s.loadLibrary)
  const openBook = useReadingStore((s) => s.openBook)
  const initDialogueTab = useReadingStore((s) => s.initDialogueTab)

  // Subscribe to normalized Claude events so live replies stream into
  // the matching annotation's thread. Mounted once per window.
  useReadingDialogue()

  useEffect(() => {
    window.clui.getTheme().then(({ isDark }) => setSystemTheme(isDark)).catch(() => {})
    const unsub = window.clui.onThemeChange((isDark) => setSystemTheme(isDark))
    return unsub
  }, [setSystemTheme])

  // Load library on mount, auto-open the first book for MVP single-book flow.
  // Kick off the dialogue tab in parallel so by the time Lee opens a card
  // the subprocess is already warm.
  useEffect(() => {
    void (async () => {
      await Promise.all([
        (async () => {
          await loadLibrary()
          const first = useReadingStore.getState().books[0]
          if (first && !useReadingStore.getState().activeSlug) {
            await openBook(first.slug)
          }
        })(),
        initDialogueTab(),
      ])
    })()
  }, [loadLibrary, openBook, initDialogueTab])

  const activeChapter = manifest?.chapters.find((c) => c.number === chapterNumber) ?? null

  void voice // keep voice subscription live; chip renders it below

  return (
    <div className="reading-root">
      <header className="reading-header">
        <button
          className="reading-toc-toggle"
          onClick={() => setTocCollapsed((v) => !v)}
          aria-label={tocCollapsed ? 'Open table of contents' : 'Collapse table of contents'}
        >
          {tocCollapsed ? '›' : '‹'}
        </button>
        <div className="reading-header-title">
          <span className="reading-header-book">
            {meta?.title ?? (booksLoaded && books.length === 0 ? 'No books ingested' : 'Loading…')}
          </span>
          {activeChapter && (
            <>
              <span className="reading-header-sep">·</span>
              <span className="reading-header-chapter">
                Ch {activeChapter.number}&nbsp;&mdash;&nbsp;{activeChapter.title}
              </span>
            </>
          )}
        </div>
        <DialogueDebugChip />
        <button
          type="button"
          className="reading-header-chip reading-palette-chip"
          aria-label={`Reading palette: ${PALETTE_LABEL[palette]}. Click to cycle.`}
          onClick={cyclePalette}
        >
          {PALETTE_LABEL[palette]}
        </button>
        <div className="reading-header-chip" aria-label="Margin voice">{voice}</div>
      </header>

      <div className={`reading-grid ${tocCollapsed ? 'toc-collapsed' : 'toc-expanded'}`}>
        <aside className="reading-toc">
          <TocRail collapsed={tocCollapsed} />
        </aside>

        <BookColumn />

        <aside className="reading-margin">
          <MarginaliaRail />
        </aside>
      </div>
    </div>
  )
}

/** Small diagnostic chip in the header showing the state of the
 * Claude-dialogue event pipeline. Lets us tell at a glance whether
 * the reading window is receiving broadcasts and whether any of them
 * matched the pending reply tab. */
function DialogueDebugChip() {
  const debug = useReadingStore((s) => s.dialogueDebug)
  const tabId = useReadingStore((s) => s.dialogue.tabId)
  const pending = useReadingStore((s) => s.dialogue.pendingAnnotationId)
  const shortTab = tabId ? tabId.slice(0, 6) : '—'
  const shortLastTab = debug.lastTabId && debug.lastTabId !== '-' ? debug.lastTabId.slice(0, 6) : '—'
  const title = `dialogue tab ${tabId ?? '(none)'}\nlast event tab ${debug.lastTabId}\npending ${pending ?? '(none)'}`
  return (
    <div className="reading-header-chip reading-debug-chip" title={title}>
      evt {debug.eventsSeen}/{debug.matchedPending} · tab {shortTab} · last {shortLastTab}:{debug.lastEventType}
    </div>
  )
}
