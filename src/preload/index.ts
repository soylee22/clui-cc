import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '../shared/types'
import type { RunOptions, NormalizedEvent, HealthReport, EnrichedError, Attachment, SessionMeta, CatalogPlugin, SessionLoadMessage } from '../shared/types'

export interface CluiAPI {
  // ─── Request-response (renderer → main) ───
  start(): Promise<{ version: string; auth: { email?: string; subscriptionType?: string; authMethod?: string }; mcpServers: string[]; projectPath: string; homePath: string }>
  createTab(): Promise<{ tabId: string }>
  prompt(tabId: string, requestId: string, options: RunOptions): Promise<void>
  cancel(requestId: string): Promise<boolean>
  stopTab(tabId: string): Promise<boolean>
  retry(tabId: string, requestId: string, options: RunOptions): Promise<void>
  status(): Promise<HealthReport>
  tabHealth(): Promise<HealthReport>
  closeTab(tabId: string): Promise<void>
  selectDirectory(): Promise<string | null>
  openExternal(url: string): Promise<boolean>
  openInTerminal(sessionId: string | null, projectPath?: string): Promise<boolean>
  attachFiles(): Promise<Attachment[] | null>
  takeScreenshot(): Promise<Attachment | null>
  pasteImage(dataUrl: string): Promise<Attachment | null>
  transcribeAudio(audioBase64: string): Promise<{ error: string | null; transcript: string | null }>
  speakText(text: string, voice?: string): Promise<{ ok: boolean; error?: string }>
  stopSpeaking(): Promise<void>
  listSkills(): Promise<Array<{ name: string; description: string; kind: 'skill' | 'command' }>>
  getDiagnostics(): Promise<any>
  respondPermission(tabId: string, questionId: string, optionId: string): Promise<boolean>
  initSession(tabId: string): void
  resetTabSession(tabId: string): void
  listSessions(projectPath?: string): Promise<SessionMeta[]>
  loadSession(sessionId: string, projectPath?: string): Promise<SessionLoadMessage[]>
  fetchMarketplace(forceRefresh?: boolean): Promise<{ plugins: CatalogPlugin[]; error: string | null }>
  listInstalledPlugins(): Promise<string[]>
  installPlugin(repo: string, pluginName: string, marketplace: string, sourcePath?: string, isSkillMd?: boolean): Promise<{ ok: boolean; error?: string }>
  uninstallPlugin(pluginName: string): Promise<{ ok: boolean; error?: string }>
  setPermissionMode(mode: string): void
  setEffort(effort: string): void
  getTheme(): Promise<{ isDark: boolean }>
  onThemeChange(callback: (isDark: boolean) => void): () => void

  // ─── Reading mode (Marginalia) ───
  readingListBooks(): Promise<Array<{ slug: string; title: string; author: string }>>
  readingLibrary(): Promise<Array<{
    slug: string
    title: string
    author: string
    totalChapters: number
    visitedChapters: number
    furthestChapter: number | null
    lastChapter: number | null
    lastPid: string | null
    lastOpenedAt: string | null
    annotationCount: number
    highlightCount: number
    threadCount: number
    totalReadingSeconds: number
  }>>
  readingLoadBook(slug: string): Promise<{ slug: string; book: Record<string, unknown>; manifest: Record<string, unknown> }>
  readingLoadChapter(slug: string, file: string): Promise<string>
  readingAppendSession(slug: string, entry: Record<string, unknown>): Promise<{ ok: boolean; error?: string }>
  readingLoadAnnotations(slug: string): Promise<{ version: number; book: string; annotations: Array<Record<string, unknown>> }>
  readingSaveAnnotations(slug: string, data: { version: number; book: string; annotations: Array<Record<string, unknown>> }, loadedAt?: string): Promise<{ ok: boolean; error?: string }>
  readingLoadSummaries(slug: string): Promise<{
    version: number
    book: string
    chapters: Array<{
      chapter: number
      title: string | null
      recap: string
      so_far: string
      motifs: string[]
      characters_introduced: string[]
      open_questions: string[]
      created: string
    }>
  }>
  /** Pop a file picker for an EPUB. Returns the absolute path, or null
   * if cancelled. */
  readingPickEpub(): Promise<string | null>
  /** Run the add-book pipeline on the given EPUB: convert to chapterised
   * markdown via book-to-reading, then pre-annotate every chapter. Emits
   * READING_ADD_BOOK_PROGRESS events throughout. Resolves with the new
   * book's slug once ready. */
  readingAddBook(opts: { epubPath: string; title: string; author: string; slug: string }): Promise<{ slug: string; error?: string }>
  onReadingAddBookProgress(callback: (evt: { stage: string; message?: string; current?: number; total?: number; error?: string }) => void): () => void
  /** Distil the current session's annotations into wiki/references/&lt;book&gt;.md. */
  readingDistilToWiki(slug: string): Promise<{ ok: boolean; path?: string; error?: string }>
  /** Permanently delete a book from the Marginalia library (reading/&lt;slug&gt;/).
   * Does not touch raw/ or wiki/. */
  readingDeleteBook(slug: string): Promise<{ ok: boolean; error?: string }>

  // ─── Window management ───
  resizeHeight(height: number): void
  setWindowWidth(width: number): void
  animateHeight(from: number, to: number, durationMs: number): Promise<void>
  hideWindow(): void
  isVisible(): Promise<boolean>
  /** OS-level click-through for transparent window regions */
  setIgnoreMouseEvents(ignore: boolean, options?: { forward?: boolean }): void
  /** Manual window drag for frameless windows */
  startWindowDrag(deltaX: number, deltaY: number): void
  /** Reset overlay to its default bottom-center position */
  resetWindowPosition(): void
  /** Open (or focus) the full app window */
  openAppWindow(): void
  /** Open (or focus) the Marginalia reading window */
  openReadingWindow(): void

  // ─── Event listeners (main → renderer) ───
  onEvent(callback: (tabId: string, event: NormalizedEvent) => void): () => void
  onTabStatusChange(callback: (tabId: string, newStatus: string, oldStatus: string) => void): () => void
  onError(callback: (tabId: string, error: EnrichedError) => void): () => void
  onSkillStatus(callback: (status: { name: string; state: string; error?: string; reason?: string }) => void): () => void
  onWindowShown(callback: () => void): () => void
}

const api: CluiAPI = {
  // ─── Request-response ───
  start: () => ipcRenderer.invoke(IPC.START),
  createTab: () => ipcRenderer.invoke(IPC.CREATE_TAB),
  prompt: (tabId, requestId, options) => ipcRenderer.invoke(IPC.PROMPT, { tabId, requestId, options }),
  cancel: (requestId) => ipcRenderer.invoke(IPC.CANCEL, requestId),
  stopTab: (tabId) => ipcRenderer.invoke(IPC.STOP_TAB, tabId),
  retry: (tabId, requestId, options) => ipcRenderer.invoke(IPC.RETRY, { tabId, requestId, options }),
  status: () => ipcRenderer.invoke(IPC.STATUS),
  tabHealth: () => ipcRenderer.invoke(IPC.TAB_HEALTH),
  closeTab: (tabId) => ipcRenderer.invoke(IPC.CLOSE_TAB, tabId),
  selectDirectory: () => ipcRenderer.invoke(IPC.SELECT_DIRECTORY),
  openExternal: (url) => ipcRenderer.invoke(IPC.OPEN_EXTERNAL, url),
  openInTerminal: (sessionId, projectPath) => ipcRenderer.invoke(IPC.OPEN_IN_TERMINAL, { sessionId, projectPath }),
  attachFiles: () => ipcRenderer.invoke(IPC.ATTACH_FILES),
  takeScreenshot: () => ipcRenderer.invoke(IPC.TAKE_SCREENSHOT),
  pasteImage: (dataUrl) => ipcRenderer.invoke(IPC.PASTE_IMAGE, dataUrl),
  transcribeAudio: (audioBase64) => ipcRenderer.invoke(IPC.TRANSCRIBE_AUDIO, audioBase64),
  speakText: (text, voice) => ipcRenderer.invoke(IPC.SPEAK_TEXT, { text, voice }),
  stopSpeaking: () => ipcRenderer.invoke(IPC.STOP_SPEAKING),
  listSkills: () => ipcRenderer.invoke(IPC.LIST_SKILLS),
  getDiagnostics: () => ipcRenderer.invoke(IPC.GET_DIAGNOSTICS),
  respondPermission: (tabId, questionId, optionId) =>
    ipcRenderer.invoke(IPC.RESPOND_PERMISSION, { tabId, questionId, optionId }),
  initSession: (tabId) => ipcRenderer.send(IPC.INIT_SESSION, tabId),
  resetTabSession: (tabId) => ipcRenderer.send(IPC.RESET_TAB_SESSION, tabId),
  listSessions: (projectPath?: string) => ipcRenderer.invoke(IPC.LIST_SESSIONS, projectPath),
  loadSession: (sessionId: string, projectPath?: string) => ipcRenderer.invoke(IPC.LOAD_SESSION, { sessionId, projectPath }),
  fetchMarketplace: (forceRefresh) => ipcRenderer.invoke(IPC.MARKETPLACE_FETCH, { forceRefresh }),
  listInstalledPlugins: () => ipcRenderer.invoke(IPC.MARKETPLACE_INSTALLED),
  installPlugin: (repo, pluginName, marketplace, sourcePath, isSkillMd) =>
    ipcRenderer.invoke(IPC.MARKETPLACE_INSTALL, { repo, pluginName, marketplace, sourcePath, isSkillMd }),
  uninstallPlugin: (pluginName) =>
    ipcRenderer.invoke(IPC.MARKETPLACE_UNINSTALL, { pluginName }),
  setPermissionMode: (mode) => ipcRenderer.send(IPC.SET_PERMISSION_MODE, mode),
  setEffort: (effort) => ipcRenderer.send(IPC.SET_EFFORT, effort),
  getTheme: () => ipcRenderer.invoke(IPC.GET_THEME),
  onThemeChange: (callback) => {
    const handler = (_e: Electron.IpcRendererEvent, isDark: boolean) => callback(isDark)
    ipcRenderer.on(IPC.THEME_CHANGED, handler)
    return () => ipcRenderer.removeListener(IPC.THEME_CHANGED, handler)
  },

  // ─── Reading mode ───
  readingListBooks: () => ipcRenderer.invoke(IPC.READING_LIST_BOOKS),
  readingLibrary: () => ipcRenderer.invoke(IPC.READING_LIBRARY),
  readingLoadBook: (slug) => ipcRenderer.invoke(IPC.READING_LOAD_BOOK, slug),
  readingLoadChapter: (slug, file) => ipcRenderer.invoke(IPC.READING_LOAD_CHAPTER, { slug, file }),
  readingAppendSession: (slug, entry) => ipcRenderer.invoke(IPC.READING_APPEND_SESSION, { slug, entry }),
  readingLoadAnnotations: (slug) => ipcRenderer.invoke(IPC.READING_LOAD_ANNOTATIONS, slug),
  readingSaveAnnotations: (slug, data, loadedAt) => ipcRenderer.invoke(IPC.READING_SAVE_ANNOTATIONS, { slug, data, loadedAt }),
  readingLoadSummaries: (slug) => ipcRenderer.invoke(IPC.READING_LOAD_SUMMARIES, slug),
  readingPickEpub: () => ipcRenderer.invoke(IPC.READING_PICK_EPUB),
  readingAddBook: (opts) => ipcRenderer.invoke(IPC.READING_ADD_BOOK, opts),
  onReadingAddBookProgress: (callback) => {
    const handler = (_e: Electron.IpcRendererEvent, evt: { stage: string; message?: string; current?: number; total?: number; error?: string }) => callback(evt)
    ipcRenderer.on(IPC.READING_ADD_BOOK_PROGRESS, handler)
    return () => ipcRenderer.removeListener(IPC.READING_ADD_BOOK_PROGRESS, handler)
  },
  readingDistilToWiki: (slug) => ipcRenderer.invoke(IPC.READING_DISTIL_TO_WIKI, slug),
  readingDeleteBook: (slug) => ipcRenderer.invoke(IPC.READING_DELETE_BOOK, slug),

  // ─── Window management ───
  resizeHeight: (height) => ipcRenderer.send(IPC.RESIZE_HEIGHT, height),
  animateHeight: (from, to, durationMs) =>
    ipcRenderer.invoke(IPC.ANIMATE_HEIGHT, { from, to, durationMs }),
  hideWindow: () => ipcRenderer.send(IPC.HIDE_WINDOW),
  isVisible: () => ipcRenderer.invoke(IPC.IS_VISIBLE),
  setIgnoreMouseEvents: (ignore, options) =>
    ipcRenderer.send(IPC.SET_IGNORE_MOUSE_EVENTS, ignore, options || {}),
  startWindowDrag: (deltaX, deltaY) =>
    ipcRenderer.send(IPC.START_WINDOW_DRAG, deltaX, deltaY),
  resetWindowPosition: () => ipcRenderer.send(IPC.RESET_WINDOW_POSITION),
  openAppWindow: () => ipcRenderer.send(IPC.OPEN_APP_WINDOW),
  openReadingWindow: () => ipcRenderer.send(IPC.OPEN_READING_WINDOW),
  setWindowWidth: (width) => ipcRenderer.send(IPC.SET_WINDOW_WIDTH, width),

  // ─── Event listeners ───
  onEvent: (callback) => {
    const channels = [
      IPC.TEXT_CHUNK, IPC.TOOL_CALL, IPC.TOOL_CALL_UPDATE,
      IPC.TOOL_CALL_COMPLETE, IPC.TASK_UPDATE, IPC.TASK_COMPLETE,
      IPC.SESSION_DEAD, IPC.SESSION_INIT, IPC.ERROR, IPC.RATE_LIMIT,
    ]
    // Single unified handler — all normalized events come through one channel
    const handler = (_e: Electron.IpcRendererEvent, tabId: string, event: NormalizedEvent) => callback(tabId, event)
    ipcRenderer.on('clui:normalized-event', handler)
    return () => ipcRenderer.removeListener('clui:normalized-event', handler)
  },

  onTabStatusChange: (callback) => {
    const handler = (_e: Electron.IpcRendererEvent, tabId: string, newStatus: string, oldStatus: string) =>
      callback(tabId, newStatus, oldStatus)
    ipcRenderer.on('clui:tab-status-change', handler)
    return () => ipcRenderer.removeListener('clui:tab-status-change', handler)
  },

  onError: (callback) => {
    const handler = (_e: Electron.IpcRendererEvent, tabId: string, error: EnrichedError) =>
      callback(tabId, error)
    ipcRenderer.on('clui:enriched-error', handler)
    return () => ipcRenderer.removeListener('clui:enriched-error', handler)
  },

  onSkillStatus: (callback) => {
    const handler = (_e: Electron.IpcRendererEvent, status: any) => callback(status)
    ipcRenderer.on(IPC.SKILL_STATUS, handler)
    return () => ipcRenderer.removeListener(IPC.SKILL_STATUS, handler)
  },

  onWindowShown: (callback) => {
    const handler = () => callback()
    ipcRenderer.on(IPC.WINDOW_SHOWN, handler)
    return () => ipcRenderer.removeListener(IPC.WINDOW_SHOWN, handler)
  },
}

contextBridge.exposeInMainWorld('clui', api)
