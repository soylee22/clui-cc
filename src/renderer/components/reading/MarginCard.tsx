import React from 'react'
import { Coffee, BookOpen, Lightning, Highlighter, Trash } from '@phosphor-icons/react'
import type { Annotation, MarginRegister } from '../../stores/readingStore'
import { useReadingStore } from '../../stores/readingStore'

/**
 * Visual treatment per register. Chatty is warm/informal, scholarly is
 * the default paper/serif, corrective is the accent-coloured pushback.
 */
const REGISTER_META: Record<MarginRegister, { label: string; Icon: typeof Coffee }> = {
  chatty: { label: 'chatty', Icon: Coffee },
  scholarly: { label: 'scholarly', Icon: BookOpen },
  corrective: { label: 'but wait', Icon: Lightning },
}

export function MarginCard({ annotation }: { annotation: Annotation }) {
  const setActiveAnnotation = useReadingStore((s) => s.setActiveAnnotation)
  const activeAnnotationId = useReadingStore((s) => s.activeAnnotationId)
  const deleteAnnotation = useReadingStore((s) => s.deleteAnnotation)
  const updateAnnotation = useReadingStore((s) => s.updateAnnotation)
  const expanded = activeAnnotationId === annotation.id

  if (annotation.type === 'highlight') {
    return (
      <div
        className={`margin-card margin-highlight ${expanded ? 'is-expanded' : 'is-collapsed'}`}
        data-annotation-id={annotation.id}
        data-paragraph-id={annotation.paragraph_id}
        onClick={() => setActiveAnnotation(expanded ? null : annotation.id)}
      >
        <div className="margin-card-head">
          <Highlighter size={14} weight="duotone" className="margin-card-icon" />
          <span className="margin-card-label">your highlight</span>
          {expanded && (
            <button
              className="margin-card-delete"
              aria-label="Delete highlight"
              onClick={(e) => { e.stopPropagation(); void deleteAnnotation(annotation.id) }}
            >
              <Trash size={12} weight="regular" />
            </button>
          )}
        </div>
        <blockquote className="margin-card-excerpt">{annotation.text_span?.excerpt ?? ''}</blockquote>
        {expanded && (
          <div className="margin-card-thread" onClick={(e) => e.stopPropagation()}>
            <textarea
              className="margin-card-reply"
              placeholder="Your note on this highlight…"
              rows={2}
              defaultValue={annotation.note ?? ''}
              onBlur={(e) => { void updateAnnotation(annotation.id, { note: e.target.value }) }}
            />
          </div>
        )}
      </div>
    )
  }

  const navigateToRef = useReadingStore((s) => s.navigateToRef)
  const register = annotation.register ?? 'scholarly'
  const { label, Icon } = REGISTER_META[register] ?? REGISTER_META.scholarly

  const formatRef = (ref: string) => {
    const m = ref.match(/^ch-(\d+)(?:-(\d+))?$/)
    if (!m) return ref
    const chapter = parseInt(m[1], 10)
    return m[2] ? `Ch ${chapter} · ¶${parseInt(m[2], 10)}` : `Ch ${chapter}`
  }

  return (
    <div
      className={`margin-card register-${register} ${expanded ? 'is-expanded' : 'is-collapsed'}`}
      data-annotation-id={annotation.id}
      data-paragraph-id={annotation.paragraph_id}
      onClick={() => setActiveAnnotation(expanded ? null : annotation.id)}
    >
      <div className="margin-card-head">
        <Icon size={14} weight="duotone" className="margin-card-icon" />
        <span className="margin-card-label">{label}</span>
      </div>
      <p className="margin-card-body">{annotation.claude_note ?? annotation.note ?? ''}</p>
      {annotation.book_refs && annotation.book_refs.length > 0 && (
        <div className="margin-card-bookrefs">
          {annotation.book_refs.map((ref) => (
            <button
              key={ref}
              className="margin-card-bookref-chip"
              onClick={(e) => { e.stopPropagation(); void navigateToRef(ref) }}
            >
              {formatRef(ref)}
            </button>
          ))}
        </div>
      )}
      {expanded && annotation.wiki_links && annotation.wiki_links.length > 0 && (
        <div className="margin-card-links">
          {annotation.wiki_links.map((l) => (
            <span key={l} className="margin-card-link-chip">{l}</span>
          ))}
        </div>
      )}
      {expanded && (
        <div className="margin-card-thread" onClick={(e) => e.stopPropagation()}>
          <textarea
            className="margin-card-reply"
            placeholder="Reply to Claude… (wired in Step 5)"
            rows={2}
            disabled
          />
        </div>
      )}
    </div>
  )
}
