import React, { useState } from 'react'
import { BookOpen, Plus, Highlighter, ChatCircleText, ClockCounterClockwise, Trash } from '@phosphor-icons/react'
import { useReadingStore, type BookLibraryEntry } from '../../stores/readingStore'

/** Format "5 days ago", "just now", etc. for a book's last-opened
 * timestamp. Falls back to "never opened" when null. */
function formatRelative(iso: string | null): string {
  if (!iso) return 'never opened'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return 'unknown'
  const delta = Date.now() - ts
  const abs = Math.abs(delta)
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (abs < minute) return 'just now'
  if (abs < hour) return `${Math.round(abs / minute)}m ago`
  if (abs < day) return `${Math.round(abs / hour)}h ago`
  if (abs < 30 * day) return `${Math.round(abs / day)}d ago`
  const months = Math.round(abs / (30 * day))
  return `${months}mo ago`
}

function formatReadingTime(seconds: number): string {
  if (seconds < 60) return '—'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours}h ${rest}m` : `${hours}h`
}

export function LibraryView() {
  const library = useReadingStore((s) => s.library)
  const booksLoaded = useReadingStore((s) => s.booksLoaded)
  const openBook = useReadingStore((s) => s.openBook)
  const startAddBook = useReadingStore((s) => s.startAddBook)
  const deleteBookFromLibrary = useReadingStore((s) => s.deleteBookFromLibrary)

  return (
    <div className="library-root">
      <div className="library-wrap">
        {!booksLoaded && <div className="library-empty">Loading your library…</div>}
        {booksLoaded && library.length === 0 && (
          <div className="library-empty">
            <p>No books yet.</p>
            <p style={{ marginTop: 8 }}>Click <strong>Add a book</strong> below to ingest your first EPUB.</p>
          </div>
        )}
        <div className="library-grid">
          {library.map((b) => (
            <LibraryCard
              key={b.slug}
              book={b}
              onOpen={() => void openBook(b.slug)}
              onDelete={() => void deleteBookFromLibrary(b.slug)}
            />
          ))}
          <button
            type="button"
            className="library-card library-card-add"
            onClick={() => void startAddBook()}
            aria-label="Add a new book to the library"
          >
            <Plus size={28} weight="duotone" />
            <div className="library-card-add-label">Add a book</div>
            <div className="library-card-add-hint">Pick an EPUB · Claude pre-annotates it</div>
          </button>
        </div>
      </div>
    </div>
  )
}

function LibraryCard({ book, onOpen, onDelete }: {
  book: BookLibraryEntry
  onOpen: () => void
  onDelete: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  const progress = book.totalChapters > 0 ? (book.visitedChapters / book.totalChapters) : 0
  const progressPct = Math.round(progress * 100)
  const resumeLabel =
    book.lastChapter != null ? `Resume Ch ${book.lastChapter}`
    : book.visitedChapters === 0 ? 'Start reading'
    : 'Open'

  return (
    <button type="button" className="library-card" onClick={onOpen}>
      <div className="library-card-head">
        <BookOpen size={20} weight="duotone" className="library-card-icon" />
        <div className="library-card-meta">
          <div className="library-card-title">{book.title}</div>
          <div className="library-card-author">{book.author}</div>
        </div>
        <button
          type="button"
          className={`library-card-delete ${confirming ? 'is-confirming' : ''}`}
          onClick={(e) => {
            e.stopPropagation()
            if (!confirming) {
              setConfirming(true)
              setTimeout(() => setConfirming(false), 3000)
            } else {
              onDelete()
            }
          }}
          aria-label={confirming ? 'Confirm delete' : 'Delete book from library'}
          title={confirming ? 'Click again to confirm delete' : 'Delete book'}
        >
          <Trash size={12} weight={confirming ? 'fill' : 'regular'} />
          {confirming && <span style={{ marginLeft: 4, fontSize: 10 }}>confirm?</span>}
        </button>
      </div>
      <div className="library-card-progress">
        <div className="library-card-bar">
          <div className="library-card-bar-fill" style={{ width: `${progressPct}%` }} />
        </div>
        <div className="library-card-progress-text">
          {book.visitedChapters}/{book.totalChapters} chapters · {progressPct}%
        </div>
      </div>
      <div className="library-card-stats">
        <span title="Highlights">
          <Highlighter size={11} weight="duotone" /> {book.highlightCount}
        </span>
        <span title="Threads with Claude">
          <ChatCircleText size={11} weight="duotone" /> {book.threadCount}
        </span>
        <span title="Last opened">
          <ClockCounterClockwise size={11} weight="duotone" /> {formatRelative(book.lastOpenedAt)}
        </span>
        <span title="Total reading time" style={{ marginLeft: 'auto' }}>
          {formatReadingTime(book.totalReadingSeconds)}
        </span>
      </div>
      <div className="library-card-cta">{resumeLabel}</div>
    </button>
  )
}
