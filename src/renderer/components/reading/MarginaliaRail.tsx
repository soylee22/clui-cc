import React, { useMemo } from 'react'
import { useReadingStore } from '../../stores/readingStore'
import { MarginCard } from './MarginCard'

/**
 * Right-rail marginalia. For the current chapter, lists all margin pins,
 * highlights, and resonance annotations anchored to paragraph IDs within
 * the chapter. Pins are grouped by paragraph_id (pid) so two pins on the
 * same paragraph cluster together.
 */
export function MarginaliaRail() {
  const annotations = useReadingStore((s) => s.annotations)
  const chapterNumber = useReadingStore((s) => s.chapterNumber)

  const chapterPins = useMemo(() => {
    if (chapterNumber == null) return []
    const pad = String(chapterNumber).padStart(2, '0')
    const prefix = `ch-${pad}-`
    return annotations
      .filter((a) => a.paragraph_id.startsWith(prefix))
      .sort((a, b) => a.paragraph_id.localeCompare(b.paragraph_id) || a.created.localeCompare(b.created))
  }, [annotations, chapterNumber])

  if (chapterNumber == null) {
    return (
      <div className="reading-margin-empty">
        <p>Marginalia will appear here once a chapter is open.</p>
      </div>
    )
  }

  if (!chapterPins.length) {
    return (
      <div className="reading-margin-empty">
        <p>No annotations on this chapter yet. Pre-annotation arrives in Step&nbsp;6.</p>
      </div>
    )
  }

  return (
    <div className="reading-margin-rail">
      {chapterPins.map((a) => (
        <MarginCard key={a.id} annotation={a} />
      ))}
    </div>
  )
}
