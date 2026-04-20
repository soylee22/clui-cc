/**
 * Inline pen-mark overlay.
 *
 * Walks the rendered DOM of a paragraph chunk and wraps annotation
 * excerpts in <mark> elements so the reader sees Claude's and Lee's
 * marks directly on the page — not just in the margin rail.
 *
 * We match by the excerpt STRING in the rendered textContent, not by
 * cached character offsets. That way the overlay survives markdown
 * formatting differences (italics, links, headings) without needing
 * the annotator to align its offsets to markdown source.
 */

import type { Annotation, MarginRegister } from '../../stores/readingStore'

const MARK_SELECTOR = 'mark.reading-mark'

/** The CSS class for the ink colour of this annotation. */
function markClassFor(ann: Annotation): string {
  if (ann.type === 'highlight' || ann.source === 'lee') return 'mark-lee'
  const register: MarginRegister = ann.register ?? 'scholarly'
  return `mark-${register}`
}

/** Remove all existing marks in the chunk, replacing each with its
 * inner text so the DOM returns to an un-annotated state before we
 * re-apply. */
function clearMarks(root: HTMLElement): void {
  const marks = root.querySelectorAll<HTMLElement>(MARK_SELECTOR)
  marks.forEach((m) => {
    const parent = m.parentNode
    if (!parent) return
    while (m.firstChild) parent.insertBefore(m.firstChild, m)
    parent.removeChild(m)
    // Collapse adjacent text nodes that the wrap left split.
    parent.normalize?.()
  })
  root.normalize?.()
}

/** Locate a start + end text-node + offset pair for a substring match
 * within the chunk's rendered text. Returns null if the excerpt isn't
 * found (e.g. chapter was edited since the pre-annotation ran). */
function locateRange(root: HTMLElement, excerpt: string): Range | null {
  if (!excerpt || excerpt.length < 2) return null
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Array<{ node: Text; start: number; end: number }> = []
  let cumulative = 0
  let node = walker.nextNode() as Text | null
  while (node) {
    const len = node.textContent?.length ?? 0
    nodes.push({ node, start: cumulative, end: cumulative + len })
    cumulative += len
    node = walker.nextNode() as Text | null
  }
  const fullText = nodes.map((n) => n.node.textContent ?? '').join('')
  // Find excerpt. We try an exact match first, then a whitespace-normalised
  // match so Claude's excerpt doesn't have to byte-match the rendered text
  // (line wraps, double spaces, smart quotes, etc.).
  let idx = fullText.indexOf(excerpt)
  if (idx < 0) {
    const norm = (s: string) => s.replace(/\s+/g, ' ').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"')
    const normFull = norm(fullText)
    const normExc = norm(excerpt)
    const normIdx = normFull.indexOf(normExc)
    if (normIdx < 0) return null
    // Translate normalised index back to raw index. Walk fullText accumulating
    // how many chars we've passed in the normalised space.
    let rawIdx = 0
    let normCount = 0
    while (rawIdx < fullText.length && normCount < normIdx) {
      const ch = fullText[rawIdx]
      const nch = norm(ch)
      rawIdx += 1
      normCount += nch.length
    }
    idx = rawIdx
  }
  const start = idx
  const end = idx + excerpt.length
  const startSeg = nodes.find((n) => n.start <= start && n.end > start)
  const endSeg = nodes.find((n) => n.start < end && n.end >= end)
  if (!startSeg || !endSeg) return null
  const range = document.createRange()
  range.setStart(startSeg.node, start - startSeg.start)
  range.setEnd(endSeg.node, end - endSeg.start)
  return range
}

/** Wrap a range in a <mark>, using surroundContents when possible and
 * falling back to extractContents for ranges that span multiple
 * elements (italics, links, etc). */
function wrapRangeInMark(range: Range, className: string, annId: string, paragraphId: string): HTMLElement | null {
  try {
    const mark = document.createElement('mark')
    mark.className = `reading-mark ${className}`
    mark.dataset.annotationId = annId
    mark.dataset.paragraphId = paragraphId
    range.surroundContents(mark)
    return mark
  } catch {
    // Range crosses element boundaries — extractContents, wrap, reinsert.
    try {
      const mark = document.createElement('mark')
      mark.className = `reading-mark ${className}`
      mark.dataset.annotationId = annId
      mark.dataset.paragraphId = paragraphId
      const contents = range.extractContents()
      mark.appendChild(contents)
      range.insertNode(mark)
      return mark
    } catch {
      return null
    }
  }
}

/**
 * Apply all marks for annotations matching the given paragraph ID.
 * Idempotent — clears existing marks before re-applying so callers can
 * re-run on every annotation change. Returns the set of applied
 * annotation IDs (those that were successfully matched + wrapped).
 */
export function applyMarks(
  root: HTMLElement,
  paragraphId: string,
  annotations: Annotation[],
  activeAnnotationId: string | null,
): Set<string> {
  clearMarks(root)
  const applied = new Set<string>()
  const forThisPid = annotations.filter((a) => a.paragraph_id === paragraphId && a.text_span?.excerpt)
  // Apply in descending excerpt-length order so a long Lee highlight that
  // contains a short Claude span both render — the short one nests inside.
  const ordered = [...forThisPid].sort((a, b) => {
    const la = a.text_span?.excerpt.length ?? 0
    const lb = b.text_span?.excerpt.length ?? 0
    return lb - la
  })
  for (const ann of ordered) {
    const excerpt = ann.text_span?.excerpt
    if (!excerpt) continue
    const range = locateRange(root, excerpt)
    if (!range) continue
    const mark = wrapRangeInMark(range, markClassFor(ann), ann.id, paragraphId)
    if (mark) {
      if (activeAnnotationId === ann.id) mark.classList.add('is-active')
      applied.add(ann.id)
    }
  }
  return applied
}

/** Compute the paragraph-level pin class so a chunk with only
 * pid-anchored (no excerpt) Claude pins still shows a gutter bar. */
export function paragraphPinClass(annotations: Annotation[], paragraphId: string): string | null {
  const spanless = annotations.find(
    (a) => a.paragraph_id === paragraphId && a.type === 'margin-pin' && !a.text_span?.excerpt,
  )
  if (!spanless) return null
  const register: MarginRegister = spanless.register ?? 'scholarly'
  return `has-pin-${register}`
}
