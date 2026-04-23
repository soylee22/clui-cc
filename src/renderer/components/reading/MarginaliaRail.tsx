import React, { useEffect, useMemo, useRef } from 'react'
import { useReadingStore } from '../../stores/readingStore'
import { MarginCard } from './MarginCard'

/**
 * Right-rail marginalia. For the current chapter, lists all margin pins,
 * highlights, and resonance annotations anchored to paragraph IDs within
 * the chapter. Scrolls the active annotation into view + pulses it when
 * it changes — driven from inline-mark clicks in BookColumn.
 */
export function MarginaliaRail() {
  const annotations = useReadingStore((s) => s.annotations)
  const chapterNumber = useReadingStore((s) => s.chapterNumber)
  const activeId = useReadingStore((s) => s.activeAnnotationId)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const lastPulsedId = useRef<string | null>(null)

  const chapterPins = useMemo(() => {
    if (chapterNumber == null) return []
    const pad = String(chapterNumber).padStart(2, '0')
    const prefix = `ch-${pad}-`
    // Sort order: regular pins by paragraph position, then chapter-recap
    // before so-far at the very end so the narrative arc reads bottom-up.
    const weight = (a: typeof annotations[number]) => {
      if (a.type === 'chapter-recap') return 2
      if (a.type === 'so-far') return 3
      return 1
    }
    return annotations
      .filter((a) => a.paragraph_id.startsWith(prefix))
      .sort((a, b) => {
        const wa = weight(a)
        const wb = weight(b)
        if (wa !== wb) return wa - wb
        return a.paragraph_id.localeCompare(b.paragraph_id) || a.created.localeCompare(b.created)
      })
  }, [annotations, chapterNumber])

  // When activeId changes (including clicks from inline marks), scroll
  // the matching margin card into view and run the pulse animation once.
  useEffect(() => {
    if (!activeId) return
    if (lastPulsedId.current === activeId) return
    const root = rootRef.current
    if (!root) return
    const card = root.querySelector<HTMLElement>(`[data-annotation-id="${activeId}"]`)
    if (!card) return
    card.scrollIntoView({ block: 'center', behavior: 'smooth' })
    card.classList.remove('is-pulsing')
    // Re-trigger animation by forcing reflow.
    void card.offsetWidth
    card.classList.add('is-pulsing')
    lastPulsedId.current = activeId
    const t = setTimeout(() => card.classList.remove('is-pulsing'), 800)
    return () => clearTimeout(t)
  }, [activeId])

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
        <p>No annotations on this chapter yet. Pre-annotation run will populate this rail shortly.</p>
      </div>
    )
  }

  return (
    <div className="reading-margin-rail" ref={rootRef}>
      {chapterPins.map((a) => (
        <MarginCard key={a.id} annotation={a} />
      ))}
    </div>
  )
}
