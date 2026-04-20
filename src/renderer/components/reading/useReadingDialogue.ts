import { useEffect } from 'react'
import { useReadingStore } from '../../stores/readingStore'

/**
 * Subscribes the reading window to the renderer event bus and routes
 * text chunks into the in-progress reply in `streamingReplies`. Mount
 * this hook once at the top of ReadingMode.
 */
export function useReadingDialogue() {
  useEffect(() => {
    const unsub = window.clui.onEvent((tabId, event) => {
      // Diagnostics: count every event the reading window receives,
      // regardless of tabId match. Visible in the header debug strip.
      useReadingStore.setState((s) => ({
        dialogueDebug: {
          eventsSeen: s.dialogueDebug.eventsSeen + 1,
          lastEventType: event.type,
          lastTabId: tabId,
          matchedPending: s.dialogueDebug.matchedPending,
        },
      }))

      const state = useReadingStore.getState()
      const dialogue = state.dialogue
      if (!dialogue.tabId || tabId !== dialogue.tabId) return
      const pendingId = dialogue.pendingAnnotationId
      if (!pendingId) return

      useReadingStore.setState((s) => ({
        dialogueDebug: { ...s.dialogueDebug, matchedPending: s.dialogueDebug.matchedPending + 1 },
      }))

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
