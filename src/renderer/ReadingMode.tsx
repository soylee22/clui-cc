import React, { useEffect, useState } from 'react'
import { useThemeStore } from './theme'
import { useReadingStore } from './stores/readingStore'
import { TocRail } from './components/reading/TocRail'
import { BookColumn } from './components/reading/BookColumn'
import { MarginaliaRail } from './components/reading/MarginaliaRail'
import { LibraryView } from './components/reading/LibraryView'
import { AddBookFlow } from './components/reading/AddBookFlow'
import { useReadingDialogue } from './components/reading/useReadingDialogue'
import { ArrowLeft, FloppyDisk } from '@phosphor-icons/react'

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
 * Entry points: library screen when no book is active, three-column
 * reading layout when a book is open, and an add-book flow modal that
 * can preempt both.
 */
export default function ReadingMode() {
  const setSystemTheme = useThemeStore((s) => s.setSystemTheme)
  const [tocCollapsed, setTocCollapsed] = useState(false)
  const [palette, setPalette] = useState<ReadingPalette>(() => loadPalette())
  const [distilStatus, setDistilStatus] = useState<'idle' | 'saving' | 'ok' | 'error'>('idle')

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

  const meta = useReadingStore((s) => s.meta)
  const manifest = useReadingStore((s) => s.manifest)
  const chapterNumber = useReadingStore((s) => s.chapterNumber)
  const voice = useReadingStore((s) => s.voice)
  const loadLibrary = useReadingStore((s) => s.loadLibrary)
  const initDialogueTab = useReadingStore((s) => s.initDialogueTab)
  const activeSlug = useReadingStore((s) => s.activeSlug)
  const applyAddBookProgress = useReadingStore((s) => s.applyAddBookProgress)
  const addBookIsOpen = useReadingStore((s) => s.addBook.isOpen)
  const closeBook = useReadingStore((s) => s.closeBook)
  const distilToWiki = useReadingStore((s) => s.distilToWiki)

  useReadingDialogue()

  useEffect(() => {
    const unsub = window.clui.onReadingAddBookProgress((evt) => applyAddBookProgress(evt))
    return unsub
  }, [applyAddBookProgress])

  useEffect(() => {
    window.clui.getTheme().then(({ isDark }) => setSystemTheme(isDark)).catch(() => {})
    const unsub = window.clui.onThemeChange((isDark) => setSystemTheme(isDark))
    return unsub
  }, [setSystemTheme])

  useEffect(() => {
    void (async () => {
      await Promise.all([loadLibrary(), initDialogueTab()])
    })()
  }, [loadLibrary, initDialogueTab])

  const activeChapter = manifest?.chapters.find((c) => c.number === chapterNumber) ?? null

  void voice // keep voice subscription live for the chip

  const handleDistil = async () => {
    setDistilStatus('saving')
    const result = await distilToWiki()
    setDistilStatus(result.ok ? 'ok' : 'error')
    setTimeout(() => setDistilStatus('idle'), 2400)
  }

  const showLibrary = !activeSlug
  const showReader = !!activeSlug

  return (
    <div className="reading-root">
      <header className="reading-header">
        {showReader ? (
          <button
            className="reading-toc-toggle"
            onClick={() => closeBook()}
            aria-label="Back to library"
            title="Back to library"
          >
            <ArrowLeft size={14} weight="bold" />
          </button>
        ) : (
          <div className="reading-toc-toggle" style={{ visibility: 'hidden' }} />
        )}
        {showReader && (
          <button
            className="reading-toc-toggle"
            onClick={() => setTocCollapsed((v) => !v)}
            aria-label={tocCollapsed ? 'Open table of contents' : 'Collapse table of contents'}
          >
            {tocCollapsed ? '›' : '‹'}
          </button>
        )}
        <div className="reading-header-title">
          {showReader ? (
            <>
              <span className="reading-header-book">{meta?.title ?? 'Loading…'}</span>
              {activeChapter && (
                <>
                  <span className="reading-header-sep">·</span>
                  <span className="reading-header-chapter">
                    Ch {activeChapter.number}&nbsp;&mdash;&nbsp;{activeChapter.title}
                  </span>
                </>
              )}
            </>
          ) : (
            <span className="reading-header-book">Marginalia — your library</span>
          )}
        </div>
        {showReader && (
          <button
            type="button"
            className="reading-header-chip reading-palette-chip"
            onClick={handleDistil}
            disabled={distilStatus === 'saving'}
            aria-label="Save this session to wiki"
            title="Distil annotations to wiki/references/<book>.md"
          >
            <FloppyDisk size={12} weight="duotone" style={{ marginRight: 6, verticalAlign: -2 }} />
            {distilStatus === 'saving' ? 'saving…' : distilStatus === 'ok' ? 'saved' : distilStatus === 'error' ? 'error' : 'save'}
          </button>
        )}
        <button
          type="button"
          className="reading-header-chip reading-palette-chip"
          aria-label={`Reading palette: ${PALETTE_LABEL[palette]}. Click to cycle.`}
          onClick={cyclePalette}
        >
          {PALETTE_LABEL[palette]}
        </button>
        {showReader && <div className="reading-header-chip" aria-label="Margin voice">{voice}</div>}
      </header>

      {addBookIsOpen && <AddBookFlow />}

      {showLibrary && !addBookIsOpen && <LibraryView />}

      {showReader && !addBookIsOpen && (
        <div className={`reading-grid ${tocCollapsed ? 'toc-collapsed' : 'toc-expanded'}`}>
          <aside className="reading-toc">
            <TocRail collapsed={tocCollapsed} />
          </aside>

          <BookColumn />

          <aside className="reading-margin">
            <MarginaliaRail />
          </aside>
        </div>
      )}
    </div>
  )
}
