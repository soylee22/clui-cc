import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useReadingStore, type Annotation } from '../../stores/readingStore'
import { applyMarks, paragraphPinClass } from './markOverlay'

/**
 * Split chapter markdown on `<!-- pid:... -->` anchors into
 * { pid, body } chunks. The first non-pid chunk is treated as chapter
 * intro (usually the `# Chapter N — Title` heading) and rendered without
 * a pid wrapper.
 */
interface Chunk {
  pid: string | null
  body: string
}
function splitByPid(md: string): Chunk[] {
  const chunks: Chunk[] = []
  const parts = md.split(/<!--\s*pid:([^\s]+)\s*-->/)
  const intro = (parts[0] ?? '').trim()
  if (intro) chunks.push({ pid: null, body: intro })
  for (let i = 1; i < parts.length; i += 2) {
    const pid = parts[i]
    const body = (parts[i + 1] ?? '').trim()
    if (body) chunks.push({ pid, body })
  }
  return chunks
}

/**
 * Find the closest `[data-pid]` ancestor of a node, or null if outside.
 * Used to anchor highlights to a paragraph chunk.
 */
function paragraphAncestor(node: Node | null): { el: HTMLElement; pid: string } | null {
  let n: Node | null = node
  while (n) {
    if (n instanceof HTMLElement && n.dataset.pid) {
      return { el: n, pid: n.dataset.pid }
    }
    n = n.parentNode
  }
  return null
}

/** Expand a selection range outward to word boundaries so a drag that
 * ends mid-word snaps out to the full word on both sides. Trims
 * surrounding punctuation/whitespace from the excerpt. */
function snapToWord(range: Range): { expanded: Range; excerpt: string } {
  const out = range.cloneRange()
  // Expand start backward while the previous character is not whitespace.
  const startNode = out.startContainer
  if (startNode.nodeType === Node.TEXT_NODE) {
    const text = (startNode as Text).data
    let i = out.startOffset
    while (i > 0 && !/\s/.test(text[i - 1])) i -= 1
    out.setStart(startNode, i)
  }
  // Expand end forward while the next character is not whitespace.
  const endNode = out.endContainer
  if (endNode.nodeType === Node.TEXT_NODE) {
    const text = (endNode as Text).data
    let j = out.endOffset
    while (j < text.length && !/\s/.test(text[j])) j += 1
    out.setEnd(endNode, j)
  }
  // Trim trailing punctuation (keep interior).
  const raw = out.toString()
  const trimmed = raw.replace(/^[\s\u2018\u2019\u201C\u201D"'(\[]+/, '').replace(/[\s\u2018\u2019\u201C\u201D"'.,;:!?)\]]+$/, '')
  return { expanded: out, excerpt: trimmed || raw.trim() }
}

/** Stable fingerprint of annotations affecting a pid, so useLayoutEffect
 * re-runs when anything in scope changes but not on unrelated changes. */
function annotationsFingerprint(anns: Annotation[], pid: string, activeId: string | null): string {
  const scoped = anns.filter((a) => a.paragraph_id === pid)
  const core = scoped.map((a) => `${a.id}|${a.type}|${a.register ?? ''}|${a.text_span?.excerpt ?? ''}`).join('∷')
  return `${core}§${activeId === null ? '' : scoped.some((a) => a.id === activeId) ? activeId : ''}`
}

/** One paragraph chunk. Encapsulates the pid wrapper + ReactMarkdown +
 * mark overlay useLayoutEffect so the effect runs per-chunk and we can
 * narrow its dependencies to just-this-pid's annotations. */
function ParagraphChunk({ pid, body }: { pid: string; body: string }) {
  const annotations = useReadingStore((s) => s.annotations)
  const activeId = useReadingStore((s) => s.activeAnnotationId)
  const ref = useRef<HTMLDivElement | null>(null)
  const fingerprint = annotationsFingerprint(annotations, pid, activeId)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    applyMarks(el, pid, annotations, activeId)
    // No cleanup needed — next run clears first.
  }, [fingerprint, pid, annotations, activeId, body])

  const pinClass = paragraphPinClass(annotations, pid)
  const className = `reading-chunk${pinClass ? ` ${pinClass}` : ''}`

  return (
    <div ref={ref} className={className} data-pid={pid}>
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{body}</ReactMarkdown>
    </div>
  )
}

export function BookColumn() {
  const markdown = useReadingStore((s) => s.chapterMarkdown)
  const loading = useReadingStore((s) => s.loadingChapter)
  const setLastPid = useReadingStore((s) => s.setLastPid)
  const chapterNumber = useReadingStore((s) => s.chapterNumber)
  const addAnnotation = useReadingStore((s) => s.addAnnotation)
  const setActiveAnnotation = useReadingStore((s) => s.setActiveAnnotation)
  const voice = useReadingStore((s) => s.voice)
  const containerRef = useRef<HTMLDivElement | null>(null)

  const chunks = useMemo(() => (markdown ? splitByPid(markdown) : []), [markdown])

  // On chapter load: jump to the bookmarked pid (or top if first_pid).
  useEffect(() => {
    const root = containerRef.current
    if (!root || !chunks.length) return
    const bookmark = useReadingStore.getState().lastPid
    if (bookmark) {
      const target = root.querySelector<HTMLDivElement>(`[data-pid="${bookmark}"]`)
      if (target) {
        target.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior })
        return
      }
    }
    root.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })
  }, [chapterNumber, chunks])

  /**
   * Capture a highlight on mouseup. Selection must be wholly inside one
   * paragraph chunk. Selection is word-snapped before storage so marks
   * never chop mid-word.
   */
  const onMouseUp = useCallback((e: React.MouseEvent) => {
    // If the click was on an existing mark, defer to the click-handler.
    if ((e.target as HTMLElement)?.closest?.('.reading-mark')) return

    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return
    const range = sel.getRangeAt(0)
    const startP = paragraphAncestor(range.startContainer)
    const endP = paragraphAncestor(range.endContainer)
    if (!startP || !endP || startP.pid !== endP.pid) return

    const { excerpt } = snapToWord(range)
    if (excerpt.length < 3) return

    const paragraphText = startP.el.textContent ?? ''
    const start = paragraphText.indexOf(excerpt)
    const end = start >= 0 ? start + excerpt.length : -1

    const annotation: Annotation = {
      id: `hl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      paragraph_id: startP.pid,
      type: 'highlight',
      register: 'scholarly',
      voice,
      source: 'lee',
      created: new Date().toISOString(),
      text_span: { start, end, excerpt },
      note: '',
      thread: [],
    }
    void addAnnotation(annotation)
    sel.removeAllRanges()
  }, [addAnnotation, voice])

  /** Click-through on inline marks: sets the matching annotation
   * active, which opens its margin card. Card scroll + pulse is done
   * by the MarginaliaRail which watches activeAnnotationId. */
  const onClick = useCallback((e: React.MouseEvent) => {
    const target = e.target as HTMLElement
    const mark = target.closest?.('.reading-mark') as HTMLElement | null
    if (!mark) return
    const annId = mark.dataset.annotationId
    if (annId) {
      setActiveAnnotation(annId)
      e.preventDefault()
      e.stopPropagation()
    }
  }, [setActiveAnnotation])

  // When an annotation becomes active (e.g. clicked from the margin
  // rail), scroll its inline mark into view if it's off-screen.
  // scrollIntoView with block='nearest' is a no-op when already visible,
  // which avoids fighting Lee's own scroll position.
  const activeAnnotationId = useReadingStore((s) => s.activeAnnotationId)
  useEffect(() => {
    if (!activeAnnotationId) return
    const root = containerRef.current
    if (!root) return
    const mark = root.querySelector<HTMLElement>(`.reading-mark[data-annotation-id="${activeAnnotationId}"]`)
    const target = mark ?? (() => {
      const ann = useReadingStore.getState().annotations.find((a) => a.id === activeAnnotationId)
      return ann ? root.querySelector<HTMLElement>(`[data-pid="${ann.paragraph_id}"]`) : null
    })()
    if (target) target.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [activeAnnotationId])

  // Intersection observation — the top-most visible pid is the bookmark.
  useEffect(() => {
    const root = containerRef.current
    if (!root) return
    const nodes = root.querySelectorAll<HTMLDivElement>('[data-pid]')
    if (!nodes.length) return

    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting)
        if (!visible.length) return
        visible.sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
        const pid = visible[0].target.getAttribute('data-pid')
        if (pid) setLastPid(pid)
      },
      { root, rootMargin: '-10% 0px -60% 0px', threshold: 0 },
    )
    nodes.forEach((n) => io.observe(n))
    return () => io.disconnect()
  }, [chunks, setLastPid])

  if (loading && !chunks.length) {
    return (
      <div className="reading-column" ref={containerRef}>
        <div className="reading-article reading-loading">Loading chapter…</div>
      </div>
    )
  }

  if (!chunks.length) {
    return (
      <div className="reading-column" ref={containerRef}>
        <article className="reading-article">
          <p className="reading-placeholder-chapter-label">No chapter loaded</p>
          <h1 className="reading-placeholder-title">Pick a book to begin</h1>
          <p>
            Use the table of contents on the left to open a chapter, or run the ingest
            script to populate <code>~/SecondBrain/reading/</code> with a book.
          </p>
        </article>
      </div>
    )
  }

  return (
    <div
      className="reading-column"
      ref={containerRef}
      onMouseUp={onMouseUp}
      onClick={onClick}
    >
      <article className="reading-article">
        {chunks.map((chunk, i) => {
          if (chunk.pid == null) {
            return (
              <div key={`intro-${i}`} className="reading-chunk reading-chunk-intro">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{chunk.body}</ReactMarkdown>
              </div>
            )
          }
          return <ParagraphChunk key={chunk.pid} pid={chunk.pid} body={chunk.body} />
        })}
      </article>
    </div>
  )
}
