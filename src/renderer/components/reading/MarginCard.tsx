import React, { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Coffee, BookOpen, Lightning, Highlighter, Trash, PaperPlaneTilt, CircleNotch } from '@phosphor-icons/react'
import type { Annotation, MarginRegister } from '../../stores/readingStore'
import { useReadingStore } from '../../stores/readingStore'

/** Render margin body as markdown so Claude's *italic*, **bold**, inline
 * `code`, and list markers come through as real formatting instead of
 * raw asterisks. Wiki-link chips ([[slug]]) are still extracted into
 * the dedicated chip row from the annotation's wiki_links array when
 * the pre-annotator provided one. */
function MarginMarkdown({ children }: { children: string }) {
  if (!children) return null
  return (
    <div className="margin-md">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{children}</ReactMarkdown>
    </div>
  )
}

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
  const replyToAnnotation = useReadingStore((s) => s.replyToAnnotation)
  const navigateToRef = useReadingStore((s) => s.navigateToRef)
  const pendingId = useReadingStore((s) => s.dialogue.pendingAnnotationId)
  const streaming = useReadingStore((s) => s.streamingReplies[annotation.id])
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

  const register = annotation.register ?? 'scholarly'
  const { label, Icon } = REGISTER_META[register] ?? REGISTER_META.scholarly

  const formatRef = (ref: string) => {
    const m = ref.match(/^ch-(\d+)(?:-(\d+))?$/)
    if (!m) return ref
    const chapter = parseInt(m[1], 10)
    return m[2] ? `Ch ${chapter} · ¶${parseInt(m[2], 10)}` : `Ch ${chapter}`
  }

  const isReplying = pendingId === annotation.id
  const anyReplyInFlight = pendingId !== null
  const thread = annotation.thread ?? []
  const hasThread = thread.length > 0
  const streamingText = streaming ?? ''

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
      <div className="margin-card-body">
        <MarginMarkdown>{annotation.claude_note ?? annotation.note ?? ''}</MarginMarkdown>
      </div>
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

      {(expanded || hasThread) && (
        <ThreadView thread={thread} streamingText={isReplying ? streamingText : null} />
      )}

      {expanded && (
        <ReplyComposer
          annotationId={annotation.id}
          disabled={anyReplyInFlight}
          isSelfReplying={isReplying}
          onSubmit={(t) => replyToAnnotation(annotation.id, t)}
        />
      )}
    </div>
  )
}

function ThreadView({ thread, streamingText }: { thread: Annotation['thread']; streamingText: string | null }) {
  const rawTurns = thread ?? []
  // Drop orphan empty Claude turns from failed past replies. Keep the
  // streaming placeholder only when we're actively replying right now.
  const turns = rawTurns.filter((t, i) => {
    if (t.role === 'claude' && !t.text) {
      const isLastTurn = i === rawTurns.length - 1
      return isLastTurn && streamingText != null
    }
    return true
  })
  const displayTurns = streamingText != null
    ? turns.map((t, i) => (i === turns.length - 1 && t.role === 'claude' ? { ...t, text: streamingText } : t))
    : turns
  if (displayTurns.length === 0) return null
  return (
    <div className="margin-thread" onClick={(e) => e.stopPropagation()}>
      {displayTurns.map((t, i) => (
        <div key={i} className={`margin-thread-turn role-${t.role}`}>
          <div className="margin-thread-role">{t.role === 'lee' ? 'Lee' : 'Claude'}</div>
          <div className="margin-thread-text">
            {t.text
              ? <MarginMarkdown>{t.text}</MarginMarkdown>
              : (streamingText != null && i === displayTurns.length - 1 && t.role === 'claude'
                  ? <span className="margin-thread-typing"><CircleNotch size={11} className="margin-thread-spinner" /> thinking…</span>
                  : null)}
          </div>
        </div>
      ))}
    </div>
  )
}

function ReplyComposer({
  annotationId,
  disabled,
  isSelfReplying,
  onSubmit,
}: {
  annotationId: string
  disabled: boolean
  isSelfReplying: boolean
  onSubmit: (text: string) => void | Promise<void>
}) {
  const [value, setValue] = useState('')
  const ref = useRef<HTMLTextAreaElement | null>(null)

  // Focus the composer when Lee opens this card.
  useEffect(() => {
    if (!disabled) ref.current?.focus()
  }, [annotationId, disabled])

  const submit = () => {
    const t = value.trim()
    if (!t) return
    void onSubmit(t)
    setValue('')
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      submit()
    }
  }

  const placeholder = isSelfReplying
    ? 'waiting on Claude…'
    : disabled
      ? 'reply in progress on another card…'
      : 'reply to Claude · ⌘↵'

  return (
    <div className="margin-card-thread margin-card-composer" onClick={(e) => e.stopPropagation()}>
      <textarea
        ref={ref}
        className="margin-card-reply"
        placeholder={placeholder}
        rows={2}
        value={value}
        disabled={disabled}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <button
        type="button"
        className="margin-card-submit"
        onClick={(e) => { e.stopPropagation(); submit() }}
        disabled={disabled || !value.trim()}
        aria-label="Send reply"
      >
        {isSelfReplying ? <CircleNotch size={14} className="margin-thread-spinner" /> : <PaperPlaneTilt size={14} weight="fill" />}
      </button>
    </div>
  )
}
