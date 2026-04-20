import React, { useEffect, useState } from 'react'
import { useThemeStore } from './theme'
import { useReadingStore } from './stores/readingStore'
import { TocRail } from './components/reading/TocRail'
import { BookColumn } from './components/reading/BookColumn'
import { MarginaliaRail } from './components/reading/MarginaliaRail'

/**
 * Reading mode — third mode alongside pill `App` and `AppShell`.
 * Three columns: TOC rail (left, collapsible) · book text (centre, serif paper) · marginalia (right).
 * Step 3: book ingest loaded, TOC and chapter renderer wired, bookmark persistence live.
 * Margin rail remains a placeholder until Step 4.
 */
export default function ReadingMode() {
  const setSystemTheme = useThemeStore((s) => s.setSystemTheme)
  const [tocCollapsed, setTocCollapsed] = useState(false)

  const books = useReadingStore((s) => s.books)
  const booksLoaded = useReadingStore((s) => s.booksLoaded)
  const meta = useReadingStore((s) => s.meta)
  const manifest = useReadingStore((s) => s.manifest)
  const chapterNumber = useReadingStore((s) => s.chapterNumber)
  const voice = useReadingStore((s) => s.voice)
  const loadLibrary = useReadingStore((s) => s.loadLibrary)
  const openBook = useReadingStore((s) => s.openBook)

  useEffect(() => {
    window.clui.getTheme().then(({ isDark }) => setSystemTheme(isDark)).catch(() => {})
    const unsub = window.clui.onThemeChange((isDark) => setSystemTheme(isDark))
    return unsub
  }, [setSystemTheme])

  // Load library on mount, auto-open the first book for MVP single-book flow.
  useEffect(() => {
    void (async () => {
      await loadLibrary()
      const first = useReadingStore.getState().books[0]
      if (first && !useReadingStore.getState().activeSlug) {
        await openBook(first.slug)
      }
    })()
  }, [loadLibrary, openBook])

  const activeChapter = manifest?.chapters.find((c) => c.number === chapterNumber) ?? null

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
