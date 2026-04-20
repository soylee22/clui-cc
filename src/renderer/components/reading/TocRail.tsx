import React from 'react'
import { useReadingStore } from '../../stores/readingStore'

/**
 * Table-of-contents rail for reading mode. Lists chapters from the active
 * book's manifest. Clicking a chapter jumps to it. The active chapter is
 * highlighted.
 */
export function TocRail({ collapsed }: { collapsed: boolean }) {
  const manifest = useReadingStore((s) => s.manifest)
  const chapterNumber = useReadingStore((s) => s.chapterNumber)
  const openChapter = useReadingStore((s) => s.openChapter)

  if (collapsed) return <div className="reading-toc-collapsed" aria-hidden />

  if (!manifest) {
    return (
      <nav className="reading-toc-list" aria-label="Table of contents">
        <h2 className="reading-toc-heading">Contents</h2>
        <p className="reading-toc-empty">Load a book to populate the table of contents.</p>
      </nav>
    )
  }

  return (
    <nav className="reading-toc-list" aria-label="Table of contents">
      <h2 className="reading-toc-heading">Contents</h2>
      <ul className="reading-toc-items">
        {manifest.chapters.map((c) => {
          const active = chapterNumber === c.number
          return (
            <li key={c.number}>
              <button
                className={`reading-toc-item ${active ? 'is-active' : ''}`}
                onClick={() => openChapter(c.number)}
              >
                <span className="reading-toc-num">{c.number}.</span>
                <span className="reading-toc-title">{c.title}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
