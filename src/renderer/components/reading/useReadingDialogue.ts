import { useEffect } from 'react'
import { useReadingStore } from '../../stores/readingStore'

/**
 * Subscribes the reading window to the renderer event bus and routes
 * text chunks into the in-progress reply in `streamingReplies`. Mount
 * this hook once at the top of ReadingMode.
 *
 * There's only ever one in-flight reply at a time (ControlPlane
 * enforces one active run per tab), so we route by the store's
 * `pendingReplyAnnotationId` — no per-request id bookkeeping needed
 * on this side.
 */
export function useReadingDialogue() {
  useEffect(() => {
    const unsub = window.clui.onEvent((tabId, event) => {
      const state = useReadingStore.getState()
      const dialogue = state.dialogue
      if (!dialogue.tabId || tabId !== dialogue.tabId) return
      const pendingId = dialogue.pendingAnnotationId
      if (!pendingId) return

      if (event.type === 'text_chunk') {
        useReadingStore.setState((s) => ({
          streamingReplies: { ...s.streamingReplies, [pendingId]: (s.streamingReplies[pendingId] ?? '') + event.text },
        }))
      } else if (event.type === 'task_complete') {
        void useReadingStore.getState().finalizePendingReply()
      } else if (event.type === 'error' || event.type === 'session_dead') {
        void useReadingStore.getState().finalizePendingReply(true)
      }
    })
    return unsub
  }, [])
}
