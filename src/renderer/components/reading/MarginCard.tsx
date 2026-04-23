import React, { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Coffee, BookOpen, Lightning, Highlighter, Trash, PaperPlaneTilt, CircleNotch, Sparkle, FilmSlate, Compass } from '@phosphor-icons/react'
import type { Annotation, MarginRegister } from '../../stores/readingStore'
import { useReadingStore } from '../../stores/readingStore'

/** Render margin body as markdown so Claude's *italic*, **bold**, inline
 * `code`, and list markers come through as real formatting instead of
 * raw asterisks. */
function MarginMarkdown({ children }: { children: string }) {
  if (!children) return null
  return (
    <div className="margin-md">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{children}</ReactMarkdown>
    </div>
  )
}

const REGISTER_META: Record<MarginRegister, { label: string; Icon: typeof Coffee }> = {
  chatty: { label: 'chatty', Icon: Coffee },
  scholarly: { label: 'scholarly', Icon: BookOpen },
  corrective: { label: 'but wait', Icon: Lightning },
  recap: { label: 'it happened', Icon: FilmSlate },
  'so-far': { label: 'so far', Icon: Compass },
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
  const isReplying = pendingId === annotation.id
  const anyReplyInFlight = pendingId !== null

  const thread = annotation.thread ?? []
  const hasThread = thread.length > 0
  const streamingText = streaming ?? ''

  if (annotation.type === 'chapter-recap' || annotation.type === 'so-far') {
    const isRecap = annotation.type === 'chapter-recap'
    const { label, Icon } = REGISTER_META[isRecap ? 'recap' : 'so-far']
    return (
      <div
        className={`margin-card margin-summary margin-summary-${isRecap ? 'recap' : 'sofar'} ${expanded ? 'is-expanded' : 'is-collapsed'}`}
        data-annotation-id={annotation.id}
        data-paragraph-id={annotation.paragraph_id}
        onClick={() => setActiveAnnotation(expanded ? null : annotation.id)}
      >
        <div className="margin-card-head">
          <Icon size={14} weight="duotone" className="margin-card-icon" />
          <span className="margin-card-label">{label}</span>
        </div>
        <div className="margin-card-body">
          <MarginMarkdown>{annotation.claude_note ?? ''}</MarginMarkdown>
        </div>
        {expanded && Array.isArray(annotation.motifs) && annotation.motifs.length > 0 && (
          <MetaChipList label="Motifs" items={annotation.motifs} />
        )}
        {expanded && Array.isArray(annotation.characters_introduced) && annotation.characters_introduced.length > 0 && (
          <MetaChipList label="New characters" items={annotation.characters_introduced} />
        )}
        {expanded && Array.isArray(annotation.open_questions) && annotation.open_questions.length > 0 && (
          <MetaChipList label="Open" items={annotation.open_questions} />
        )}
        {(expanded || hasThread) && (
          <ThreadView thread={thread} streamingText={isReplying ? streamingText : null} />
        )}
        {expanded && (
          <ReplyComposer
            annotationId={annotation.id}
            disabled={anyReplyInFlight}
            isSelfReplying={isReplying}
            placeholder={isRecap ? 'ask about this chapter · ⌘↵' : 'ask about where we are · ⌘↵'}
            onSubmit={(t) => replyToAnnotation(annotation.id, t)}
          />
        )}
      </div>
    )
  }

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

        {(expanded || hasThread) && (
          <ThreadView thread={thread} streamingText={isReplying ? streamingText : null} />
        )}

        {expanded && (
          <HighlightComposer
            annotation={annotation}
            disabled={anyReplyInFlight}
            isSelfReplying={isReplying}
            onSaveNote={(text) => void updateAnnotation(annotation.id, { note: text })}
            onAskClaude={(text) => replyToAnnotation(annotation.id, text)}
          />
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
          placeholder="reply to Claude · ⌘↵"
          onSubmit={(t) => replyToAnnotation(annotation.id, t)}
        />
      )}
    </div>
  )
}

function MetaChipList({ label, items }: { label: string; items: string[] }) {
  return (
    <div className="margin-meta-list">
      <div className="margin-meta-label">{label}</div>
      <div className="margin-meta-chips">
        {items.map((item, i) => (
          <span key={i} className="margin-meta-chip">{item}</span>
        ))}
      </div>
    </div>
  )
}

function ThreadView({ thread, streamingText }: { thread: Annotation['thread']; streamingText: string | null }) {
  const rawTurns = thread ?? []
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
  placeholder,
  onSubmit,
}: {
  annotationId: string
  disabled: boolean
  isSelfReplying: boolean
  placeholder: string
  onSubmit: (text: string) => void | Promise<void>
}) {
  const [value, setValue] = useState('')
  const ref = useRef<HTMLTextAreaElement | null>(null)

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

  const ph = isSelfReplying ? 'waiting on Claude…'
    : disabled ? 'reply in progress on another card…'
    : placeholder

  return (
    <div className="margin-card-thread margin-card-composer" onClick={(e) => e.stopPropagation()}>
      <textarea
        ref={ref}
        className="margin-card-reply"
        placeholder={ph}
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

/**
 * Composer for Lee's own highlight cards. Two modes in one input:
 *   - Type a thought and blur → saved as a private note.
 *   - Click the ✨ button or ⌘↵ → Claude replies in a thread, like on a
 *     Claude-initiated margin pin. Seed text becomes the first Lee turn.
 */
function HighlightComposer({
  annotation,
  disabled,
  isSelfReplying,
  onSaveNote,
  onAskClaude,
}: {
  annotation: Annotation
  disabled: boolean
  isSelfReplying: boolean
  onSaveNote: (text: string) => void
  onAskClaude: (text: string) => void | Promise<void>
}) {
  const [value, setValue] = useState(annotation.note ?? '')
  const ref = useRef<HTMLTextAreaElement | null>(null)
  const initialRef = useRef(annotation.note ?? '')

  useEffect(() => {
    if (!disabled) ref.current?.focus()
  }, [annotation.id, disabled])

  const ask = () => {
    const t = value.trim()
    if (!t) return
    // Save whatever Lee typed as a note too, so it's preserved alongside
    // the thread he's about to open.
    if (t !== initialRef.current) onSaveNote(t)
    void onAskClaude(t)
    setValue('')
    initialRef.current = ''
  }

  const onBlur = () => {
    if (disabled) return
    if (value !== initialRef.current) {
      onSaveNote(value)
      initialRef.current = value
    }
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      ask()
    }
  }

  const placeholder = isSelfReplying ? 'waiting on Claude…'
    : disabled ? 'reply in progress on another card…'
    : 'note to self · ⌘↵ to ask Claude'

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
        onBlur={onBlur}
      />
      <button
        type="button"
        className="margin-card-submit"
        onClick={(e) => { e.stopPropagation(); ask() }}
        disabled={disabled || !value.trim()}
        aria-label="Ask Claude about this highlight"
        title="Ask Claude about this highlight"
      >
        {isSelfReplying ? <CircleNotch size={14} className="margin-thread-spinner" /> : <Sparkle size={14} weight="fill" />}
      </button>
    </div>
  )
}
