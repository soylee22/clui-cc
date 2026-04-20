import React, { useCallback, useEffect, useMemo, useRef } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useReadingStore, type Annotation } from '../../stores/readingStore'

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
  // After split, `parts` layout is [intro, pid1, body1, pid2, body2, ...]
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
 * Renders one chapter of the active book. Each paragraph is wrapped in a
 * `<div data-pid>` so intersection observation can track the top-most
 * visible paragraph and persist it as the scroll bookmark.
 */
/**
 * Find the closest `[data-pid]` ancestor of a node, or null if outside.
 * Used to ensure highlight captures are anchored to a paragraph chunk.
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

export function BookColumn() {
  const markdown = useReadingStore((s) => s.chapterMarkdown)
  const loading = useReadingStore((s) => s.loadingChapter)
  const setLastPid = useReadingStore((s) => s.setLastPid)
  const chapterNumber = useReadingStore((s) => s.chapterNumber)
  const addAnnotation = useReadingStore((s) => s.addAnnotation)
  const voice = useReadingStore((s) => s.voice)
  const containerRef = useRef<HTMLDivElement | null>(null)

  const chunks = useMemo(() => (markdown ? splitByPid(markdown) : []), [markdown])

  // On chapter load: jump to the bookmarked pid (or top if first_pid).
  // Reads lastPid from the store non-reactively so this runs once per chapter
  // change, not on every scroll-driven lastPid update.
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
   * Capture a highlight on mouseup. The selection must be wholly inside one
   * paragraph chunk. The pid + excerpt is persisted as an annotation so
   * Step 5 can open a scoped Claude thread from it.
   */
  const onMouseUp = useCallback(() => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return
    const range = sel.getRangeAt(0)
    const startP = paragraphAncestor(range.startContainer)
    const endP = paragraphAncestor(range.endContainer)
    if (!startP || !endP || startP.pid !== endP.pid) return
    const excerpt = range.toString().trim()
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
      text_span: start >= 0 ? { start, end, excerpt } : { start: -1, end: -1, excerpt },
      note: '',
      thread: [],
    }
    void addAnnotation(annotation)
    sel.removeAllRanges()
  }, [addAnnotation, voice])

  // Intersection observation — the top-most visible pid is the bookmark.
  useEffect(() => {
    const root = containerRef.current
    if (!root) return
    const nodes = root.querySelectorAll<HTMLDivElement>('[data-pid]')
    if (!nodes.length) return

    // rootMargin offsets the viewport so the "top visible" pid is the first
    // paragraph entering the upper third of the viewport, not the exact top.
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
    <div className="reading-column" ref={containerRef} onMouseUp={onMouseUp}>
      <article className="reading-article">
        {chunks.map((chunk, i) => {
          const content = (
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{chunk.body}</ReactMarkdown>
          )
          if (chunk.pid == null) {
            return (
              <div key={`intro-${i}`} className="reading-chunk reading-chunk-intro">
                {content}
              </div>
            )
          }
          return (
            <div key={chunk.pid} className="reading-chunk" data-pid={chunk.pid}>
              {content}
            </div>
          )
        })}
      </article>
    </div>
  )
}
