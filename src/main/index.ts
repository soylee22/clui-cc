import { app, BrowserWindow, ipcMain, dialog, screen, globalShortcut, Tray, Menu, nativeImage, nativeTheme, shell, systemPreferences, session } from 'electron'
import { join, resolve } from 'path'
import { existsSync, readdirSync, statSync, createReadStream } from 'fs'
import { createInterface } from 'readline'
import { homedir } from 'os'
import { ControlPlane } from './claude/control-plane'
import { ensureSkills, type SkillStatus } from './skills/installer'
import { fetchCatalog, listInstalled, installPlugin, uninstallPlugin } from './marketplace/catalog'
import { log as _log, LOG_FILE, flushLogs } from './logger'
import { getCliEnv } from './cli-env'
import { listBooks as readingListBooks, listBooksWithProgress as readingListBooksWithProgress, loadBook as readingLoadBook, loadChapter as readingLoadChapter, appendSession as readingAppendSession, loadAnnotations as readingLoadAnnotations, saveAnnotations as readingSaveAnnotations, loadSummaries as readingLoadSummaries, deleteBook as readingDeleteBook, type AnnotationsFile } from './reading'
import { spawn } from 'node:child_process'
import { IPC } from '../shared/types'
import type { RunOptions, NormalizedEvent, EnrichedError } from '../shared/types'

const DEBUG_MODE = process.env.CLUI_DEBUG === '1'
const SPACES_DEBUG = DEBUG_MODE || process.env.CLUI_SPACES_DEBUG === '1'

function getContentSecurityPolicy(): string {
  const isDev = !!process.env.ELECTRON_RENDERER_URL
  const connectSrc = isDev
    ? "connect-src 'self' ws://localhost:* http://localhost:*;"
    : "connect-src 'self';"
  const scriptSrc = isDev
    ? "script-src 'self' 'unsafe-inline' 'unsafe-eval';"
    : "script-src 'self';"

  return [
    "default-src 'none'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'self'",
    connectSrc,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-src 'none'",
  ].join('; ')
}

function installContentSecurityPolicy(): void {
  const csp = getContentSecurityPolicy()
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    })
  })
}

function log(msg: string): void {
  _log('main', msg)
}

let mainWindow: BrowserWindow | null = null
let appWindow: BrowserWindow | null = null
let readingWindow: BrowserWindow | null = null
let tray: Tray | null = null
let screenshotCounter = 0
let toggleSequence = 0
let lastWindowBounds: Electron.Rectangle | null = null
let lastAppWindowBounds: Electron.Rectangle | null = null
let lastReadingWindowBounds: Electron.Rectangle | null = null

// Feature flag: enable PTY interactive permissions transport
const INTERACTIVE_PTY = process.env.CLUI_INTERACTIVE_PERMISSIONS_PTY === '1'

const controlPlane = new ControlPlane(INTERACTIVE_PTY)

// Keep native width fixed to avoid renderer animation vs setBounds race.
// The UI itself still launches in compact mode; extra width is transparent/click-through.
const BAR_WIDTH = 1040
const PILL_HEIGHT = 720  // Fixed native window height — extra room for expanded UI + shadow buffers
const PILL_BOTTOM_MARGIN = 24

// ─── Broadcast to renderer ───

function broadcast(channel: string, ...args: unknown[]): void {
  for (const w of [mainWindow, appWindow, readingWindow]) {
    if (w && !w.isDestroyed()) {
      w.webContents.send(channel, ...args)
    }
  }
}

function snapshotWindowState(reason: string): void {
  if (!SPACES_DEBUG) return
  if (!mainWindow || mainWindow.isDestroyed()) {
    log(`[spaces] ${reason} window=none`)
    return
  }

  const b = mainWindow.getBounds()
  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  const visibleOnAll = mainWindow.isVisibleOnAllWorkspaces()
  const wcFocused = mainWindow.webContents.isFocused()

  log(
    `[spaces] ${reason} ` +
    `vis=${mainWindow.isVisible()} focused=${mainWindow.isFocused()} wcFocused=${wcFocused} ` +
    `alwaysOnTop=${mainWindow.isAlwaysOnTop()} allWs=${visibleOnAll} ` +
    `bounds=(${b.x},${b.y},${b.width}x${b.height}) ` +
    `cursor=(${cursor.x},${cursor.y}) display=${display.id} ` +
    `workArea=(${display.workArea.x},${display.workArea.y},${display.workArea.width}x${display.workArea.height})`
  )
}

function scheduleToggleSnapshots(toggleId: number, phase: 'show' | 'hide'): void {
  if (!SPACES_DEBUG) return
  const probes = [0, 100, 400, 1200]
  for (const delay of probes) {
    setTimeout(() => {
      snapshotWindowState(`toggle#${toggleId} ${phase} +${delay}ms`)
    }, delay)
  }
}


// ─── Wire ControlPlane events → renderer ───

controlPlane.on('event', (tabId: string, event: NormalizedEvent) => {
  broadcast('clui:normalized-event', tabId, event)
})

controlPlane.on('tab-status-change', (tabId: string, newStatus: string, oldStatus: string) => {
  broadcast('clui:tab-status-change', tabId, newStatus, oldStatus)
})

controlPlane.on('error', (tabId: string, error: EnrichedError) => {
  broadcast('clui:enriched-error', tabId, error)
})

// ─── Window Creation ───

function createWindow(): void {
  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  const { width: screenWidth, height: screenHeight } = display.workAreaSize
  const { x: dx, y: dy } = display.workArea

  const x = dx + Math.round((screenWidth - BAR_WIDTH) / 2)
  const y = dy + screenHeight - PILL_HEIGHT - PILL_BOTTOM_MARGIN

  mainWindow = new BrowserWindow({
    width: BAR_WIDTH,
    height: PILL_HEIGHT,
    x,
    y,
    ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),  // NSPanel — non-activating, joins all spaces
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    roundedCorners: true,
    backgroundColor: '#00000000',
    show: false,
    icon: join(__dirname, '../../resources/icon.icns'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  })
  lastWindowBounds = mainWindow.getBounds()

  // Belt-and-suspenders: panel already joins all spaces and floats,
  // but explicit flags ensure correct behavior on older Electron builds.
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  mainWindow.setAlwaysOnTop(true, 'screen-saver')
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault()
  })

  mainWindow.once('ready-to-show', () => {
    mainWindow?.webContents.setZoomFactor(1.35)
    // Enable OS-level click-through for transparent regions.
    // { forward: true } ensures mousemove events still reach the renderer
    // so it can toggle click-through off when cursor enters interactive UI.
    mainWindow?.setIgnoreMouseEvents(true, { forward: true })
    // NOTE: the pill is created hidden on launch. App window opens instead.
    // ⌥+Space (or tray) surfaces the pill on demand.
    if (process.env.ELECTRON_RENDERER_URL) {
      mainWindow?.webContents.openDevTools({ mode: 'detach' })
    }
  })

  let forceQuit = false
  app.on('before-quit', () => { forceQuit = true })
  mainWindow.on('close', (e) => {
    if (!forceQuit) {
      e.preventDefault()
      mainWindow?.hide()
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function createAppWindow(): void {
  // Show Dock icon + Cmd+Tab presence for the full app experience.
  if (process.platform === 'darwin' && app.dock) {
    app.dock.show().catch(() => {})
  }

  if (appWindow && !appWindow.isDestroyed()) {
    appWindow.show()
    appWindow.focus()
    return
  }

  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  const { width: sw, height: sh } = display.workAreaSize
  const { x: dx, y: dy } = display.workArea

  const bounds = lastAppWindowBounds ?? {
    width: Math.min(1120, Math.round(sw * 0.7)),
    height: Math.min(800, Math.round(sh * 0.82)),
    x: dx + Math.round((sw - Math.min(1120, Math.round(sw * 0.7))) / 2),
    y: dy + Math.round((sh - Math.min(800, Math.round(sh * 0.82))) / 2),
  }

  appWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 720,
    minHeight: 520,
    title: 'Clui CC',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 16 },
    backgroundColor: '#1f1f1d',
    show: false,
    icon: join(__dirname, '../../resources/icon.icns'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  })

  appWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  appWindow.webContents.on('will-navigate', (e) => e.preventDefault())

  appWindow.once('ready-to-show', () => {
    appWindow?.show()
    appWindow?.webContents.setZoomFactor(1.15)
  })

  appWindow.on('close', () => {
    if (appWindow && !appWindow.isDestroyed()) {
      lastAppWindowBounds = appWindow.getBounds()
    }
  })

  appWindow.on('closed', () => {
    appWindow = null
    // Return to accessory-app mode: hides the Dock icon so the pill stays
    // a proper overlay (doesn't steal focus from other apps).
    if (process.platform === 'darwin' && app.dock) {
      app.dock.hide()
    }
  })

  const baseUrl = process.env.ELECTRON_RENDERER_URL
  if (baseUrl) {
    appWindow.loadURL(`${baseUrl}${baseUrl.includes('?') ? '&' : '?'}mode=app`)
  } else {
    appWindow.loadFile(join(__dirname, '../renderer/index.html'), { search: 'mode=app' })
  }
}

function toggleAppWindow(): void {
  if (appWindow && !appWindow.isDestroyed()) {
    if (appWindow.isVisible() && appWindow.isFocused()) {
      appWindow.hide()
    } else {
      appWindow.show()
      appWindow.focus()
    }
  } else {
    createAppWindow()
  }
}

function createReadingWindow(): void {
  if (process.platform === 'darwin' && app.dock) {
    app.dock.show().catch(() => {})
  }

  if (readingWindow && !readingWindow.isDestroyed()) {
    readingWindow.show()
    readingWindow.focus()
    return
  }

  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  const { width: sw, height: sh } = display.workAreaSize
  const { x: dx, y: dy } = display.workArea

  const bounds = lastReadingWindowBounds ?? {
    width: Math.min(1280, Math.round(sw * 0.78)),
    height: Math.min(880, Math.round(sh * 0.86)),
    x: dx + Math.round((sw - Math.min(1280, Math.round(sw * 0.78))) / 2),
    y: dy + Math.round((sh - Math.min(880, Math.round(sh * 0.86))) / 2),
  }

  readingWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 880,
    minHeight: 600,
    title: 'Clui CC — Reading',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 16 },
    backgroundColor: '#1F1B16',
    show: false,
    icon: join(__dirname, '../../resources/icon.icns'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  })

  readingWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  readingWindow.webContents.on('will-navigate', (e) => e.preventDefault())

  readingWindow.once('ready-to-show', () => {
    readingWindow?.show()
  })

  readingWindow.on('close', () => {
    if (readingWindow && !readingWindow.isDestroyed()) {
      lastReadingWindowBounds = readingWindow.getBounds()
    }
  })

  readingWindow.on('closed', () => {
    readingWindow = null
    if (process.platform === 'darwin' && app.dock && !appWindow) {
      app.dock.hide()
    }
  })

  const baseUrl = process.env.ELECTRON_RENDERER_URL
  if (baseUrl) {
    readingWindow.loadURL(`${baseUrl}${baseUrl.includes('?') ? '&' : '?'}mode=reading`)
  } else {
    readingWindow.loadFile(join(__dirname, '../renderer/index.html'), { search: 'mode=reading' })
  }
}

function toggleReadingWindow(): void {
  if (readingWindow && !readingWindow.isDestroyed()) {
    if (readingWindow.isVisible() && readingWindow.isFocused()) {
      readingWindow.hide()
    } else {
      readingWindow.show()
      readingWindow.focus()
    }
  } else {
    createReadingWindow()
  }
}

function showWindow(source = 'unknown'): void {
  if (!mainWindow) return
  const toggleId = ++toggleSequence

  if (lastWindowBounds) {
    mainWindow.setBounds(lastWindowBounds)
  }

  // Always re-assert space membership — the flag can be lost after hide/show cycles
  // and must be set before show() so the window joins the active Space, not its
  // last-known Space.
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

  if (SPACES_DEBUG) {
    const b = mainWindow.getBounds()
    log(`[spaces] showWindow#${toggleId} source=${source} preserve-bounds=(${b.x},${b.y},${b.width}x${b.height})`)
    snapshotWindowState(`showWindow#${toggleId} pre-show`)
  }
  // As an accessory app (app.dock.hide), show() + focus gives keyboard
  // without deactivating the active app — hover preserved everywhere.
  mainWindow.show()
  if (lastWindowBounds) {
    mainWindow.setBounds(lastWindowBounds)
  }
  mainWindow.webContents.focus()
  broadcast(IPC.WINDOW_SHOWN)
  if (SPACES_DEBUG) scheduleToggleSnapshots(toggleId, 'show')
}

function resetWindowPosition(): void {
  if (!mainWindow) return

  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  const { width: sw, height: sh } = display.workAreaSize
  const { x: dx, y: dy } = display.workArea

  mainWindow.setBounds({
    x: dx + Math.round((sw - BAR_WIDTH) / 2),
    y: dy + sh - PILL_HEIGHT - PILL_BOTTOM_MARGIN,
    width: BAR_WIDTH,
    height: PILL_HEIGHT,
  })
  lastWindowBounds = mainWindow.getBounds()
}

function toggleWindow(source = 'unknown'): void {
  if (!mainWindow) return
  const toggleId = ++toggleSequence
  if (SPACES_DEBUG) {
    log(`[spaces] toggle#${toggleId} source=${source} start`)
    snapshotWindowState(`toggle#${toggleId} pre`)
  }

  if (mainWindow.isVisible()) {
    mainWindow.hide()
    if (SPACES_DEBUG) scheduleToggleSnapshots(toggleId, 'hide')
  } else {
    showWindow(source)
  }
}

// ─── Resize ───
// Fixed-height mode: ignore renderer resize events to prevent jank.
// The native window stays at PILL_HEIGHT; all expand/collapse happens inside the renderer.

ipcMain.on(IPC.RESIZE_HEIGHT, () => {
  // No-op — fixed height window, no dynamic resize
})

ipcMain.on(IPC.SET_WINDOW_WIDTH, () => {
  // No-op — native width is fixed to keep expand/collapse animation smooth.
})

ipcMain.handle(IPC.ANIMATE_HEIGHT, () => {
  // No-op — kept for API compat, animation handled purely in renderer
})

ipcMain.on(IPC.HIDE_WINDOW, () => {
  mainWindow?.hide()
})

ipcMain.handle(IPC.IS_VISIBLE, () => {
  return mainWindow?.isVisible() ?? false
})

// OS-level click-through toggle — renderer calls this on mousemove
// to enable clicks on interactive UI while passing through transparent areas
ipcMain.on(IPC.SET_IGNORE_MOUSE_EVENTS, (event, ignore: boolean, options?: { forward?: boolean }) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (win && !win.isDestroyed()) {
    win.setIgnoreMouseEvents(ignore, options || {})
  }
})

// Manual window drag — works reliably with frameless + setIgnoreMouseEvents
ipcMain.on(IPC.START_WINDOW_DRAG, (event, deltaX: number, deltaY: number) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (win && !win.isDestroyed()) {
    const [x, y] = win.getPosition()
    // Vertical is handled in two phases in the renderer: window first (until macOS clamps),
    // then CSS translateY within the window — so deltaY here is always within allowed range
    win.setPosition(Math.round(x + deltaX), Math.round(y + deltaY))
    lastWindowBounds = win.getBounds()
  }
})

ipcMain.on(IPC.RESET_WINDOW_POSITION, () => {
  resetWindowPosition()
})

ipcMain.on(IPC.OPEN_READING_WINDOW, () => {
  toggleReadingWindow()
})

ipcMain.on(IPC.OPEN_APP_WINDOW, () => {
  toggleAppWindow()
})

// ─── IPC Handlers (typed, strict) ───

ipcMain.handle(IPC.START, async () => {
  log('IPC START — fetching static CLI info')
  const { execSync } = require('child_process')

  let version = 'unknown'
  try {
    version = execSync('claude -v', { encoding: 'utf-8', timeout: 5000, env: getCliEnv() }).trim()
  } catch {}

  let auth: { email?: string; subscriptionType?: string; authMethod?: string } = {}
  try {
    const raw = execSync('claude auth status', { encoding: 'utf-8', timeout: 5000, env: getCliEnv() }).trim()
    auth = JSON.parse(raw)
  } catch {}

  let mcpServers: string[] = []
  try {
    const raw = execSync('claude mcp list', { encoding: 'utf-8', timeout: 5000, env: getCliEnv() }).trim()
    if (raw) mcpServers = raw.split('\n').filter(Boolean)
  } catch {}

  const home = homedir()
  const secondBrain = join(home, 'SecondBrain')
  const projectPath = existsSync(secondBrain) ? secondBrain : home
  log(`START: projectPath resolved to ${projectPath} (home=${home}, cwd=${process.cwd()})`)
  return { version, auth, mcpServers, projectPath, homePath: home }
})

ipcMain.handle(IPC.CREATE_TAB, () => {
  const tabId = controlPlane.createTab()
  log(`IPC CREATE_TAB → ${tabId}`)
  return { tabId }
})

ipcMain.on(IPC.INIT_SESSION, (_event, tabId: string) => {
  log(`IPC INIT_SESSION: ${tabId}`)
  controlPlane.initSession(tabId)
})

ipcMain.on(IPC.RESET_TAB_SESSION, (_event, tabId: string) => {
  log(`IPC RESET_TAB_SESSION: ${tabId}`)
  controlPlane.resetTabSession(tabId)
})

ipcMain.handle(IPC.PROMPT, async (_event, { tabId, requestId, options }: { tabId: string; requestId: string; options: RunOptions }) => {
  if (DEBUG_MODE) {
    log(`IPC PROMPT: tab=${tabId} req=${requestId} prompt="${options.prompt.substring(0, 100)}"`)
  } else {
    log(`IPC PROMPT: tab=${tabId} req=${requestId}`)
  }

  if (!tabId) {
    throw new Error('No tabId provided — prompt rejected')
  }
  if (!requestId) {
    throw new Error('No requestId provided — prompt rejected')
  }

  try {
    await controlPlane.submitPrompt(tabId, requestId, options)
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    log(`PROMPT error: ${msg}`)
    throw err
  }
})

ipcMain.handle(IPC.CANCEL, (_event, requestId: string) => {
  log(`IPC CANCEL: ${requestId}`)
  return controlPlane.cancel(requestId)
})

ipcMain.handle(IPC.STOP_TAB, (_event, tabId: string) => {
  log(`IPC STOP_TAB: ${tabId}`)
  return controlPlane.cancelTab(tabId)
})

ipcMain.handle(IPC.RETRY, async (_event, { tabId, requestId, options }: { tabId: string; requestId: string; options: RunOptions }) => {
  log(`IPC RETRY: tab=${tabId} req=${requestId}`)
  return controlPlane.retry(tabId, requestId, options)
})

ipcMain.handle(IPC.STATUS, () => {
  return controlPlane.getHealth()
})

ipcMain.handle(IPC.TAB_HEALTH, () => {
  return controlPlane.getHealth()
})

ipcMain.handle(IPC.CLOSE_TAB, (_event, tabId: string) => {
  log(`IPC CLOSE_TAB: ${tabId}`)
  controlPlane.closeTab(tabId)
})

ipcMain.on(IPC.SET_PERMISSION_MODE, (_event, mode: string) => {
  if (mode !== 'ask' && mode !== 'auto' && mode !== 'plan') {
    log(`IPC SET_PERMISSION_MODE: invalid mode "${mode}" — ignoring`)
    return
  }
  log(`IPC SET_PERMISSION_MODE: ${mode}`)
  controlPlane.setPermissionMode(mode)
})

ipcMain.on(IPC.SET_EFFORT, (_event, effort: string) => {
  const valid = ['low', 'medium', 'high', 'xhigh', 'max']
  if (!valid.includes(effort)) {
    log(`IPC SET_EFFORT: invalid effort "${effort}" — ignoring`)
    return
  }
  log(`IPC SET_EFFORT: ${effort}`)
  controlPlane.setEffort(effort as 'low' | 'medium' | 'high' | 'xhigh' | 'max')
})

ipcMain.handle(IPC.RESPOND_PERMISSION, (_event, { tabId, questionId, optionId }: { tabId: string; questionId: string; optionId: string }) => {
  log(`IPC RESPOND_PERMISSION: tab=${tabId} question=${questionId} option=${optionId}`)
  return controlPlane.respondToPermission(tabId, questionId, optionId)
})

ipcMain.handle(IPC.LIST_SESSIONS, async (_e, projectPath?: string) => {
  log(`IPC LIST_SESSIONS ${projectPath ? `(path=${projectPath})` : ''}`)
  try {
    const cwd = projectPath || process.cwd()
    // Validate projectPath — reject null bytes, newlines, non-absolute paths
    if (/[\0\r\n]/.test(cwd) || !cwd.startsWith('/')) {
      log(`LIST_SESSIONS: rejected invalid projectPath: ${cwd}`)
      return []
    }
    // Claude stores project sessions at ~/.claude/projects/<encoded-path>/
    // Path encoding: replace all '/' with '-' (leading '/' becomes leading '-')
    const encodedPath = cwd.replace(/\//g, '-')
    const sessionsDir = join(homedir(), '.claude', 'projects', encodedPath)
    if (!existsSync(sessionsDir)) {
      log(`LIST_SESSIONS: directory not found: ${sessionsDir}`)
      return []
    }
    const files = readdirSync(sessionsDir).filter((f: string) => f.endsWith('.jsonl'))

    const sessions: Array<{ sessionId: string; slug: string | null; firstMessage: string | null; lastTimestamp: string; size: number }> = []

    // UUID v4 regex — only consider files named as valid UUIDs
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

    for (const file of files) {
      // The filename (without .jsonl) IS the canonical resume ID for `claude --resume`
      const fileSessionId = file.replace(/\.jsonl$/, '')
      if (!UUID_RE.test(fileSessionId)) continue // skip non-UUID files

      const filePath = join(sessionsDir, file)
      const stat = statSync(filePath)
      if (stat.size < 100) continue // skip trivially small files

      // Read lines to extract metadata and validate transcript schema
      const meta: { validated: boolean; slug: string | null; firstMessage: string | null; lastTimestamp: string | null } = {
        validated: false, slug: null, firstMessage: null, lastTimestamp: null,
      }

      await new Promise<void>((resolve) => {
        const rl = createInterface({ input: createReadStream(filePath) })
        rl.on('line', (line: string) => {
          try {
            const obj = JSON.parse(line)
            // Validate: must have expected Claude transcript fields
            if (!meta.validated && obj.type && obj.uuid && obj.timestamp) {
              meta.validated = true
            }
            if (obj.slug && !meta.slug) meta.slug = obj.slug
            if (obj.timestamp) meta.lastTimestamp = obj.timestamp
            if (obj.type === 'user' && !meta.firstMessage) {
              const content = obj.message?.content
              if (typeof content === 'string') {
                meta.firstMessage = content.substring(0, 100)
              } else if (Array.isArray(content)) {
                const textPart = content.find((p: any) => p.type === 'text')
                meta.firstMessage = textPart?.text?.substring(0, 100) || null
              }
            }
          } catch {}
          // Read all lines to get the last timestamp
        })
        rl.on('close', () => resolve())
      })

      if (meta.validated) {
        sessions.push({
          sessionId: fileSessionId,
          slug: meta.slug,
          firstMessage: meta.firstMessage,
          lastTimestamp: meta.lastTimestamp || stat.mtime.toISOString(),
          size: stat.size,
        })
      }
    }

    // Sort by last timestamp, most recent first
    sessions.sort((a, b) => new Date(b.lastTimestamp).getTime() - new Date(a.lastTimestamp).getTime())
    return sessions.slice(0, 20) // Return top 20
  } catch (err) {
    log(`LIST_SESSIONS error: ${err}`)
    return []
  }
})

// Load conversation history from a session's JSONL file
ipcMain.handle(IPC.LOAD_SESSION, async (_e, arg: { sessionId: string; projectPath?: string } | string) => {
  const sessionId = typeof arg === 'string' ? arg : arg.sessionId
  const projectPath = typeof arg === 'string' ? undefined : arg.projectPath
  log(`IPC LOAD_SESSION ${sessionId}${projectPath ? ` (path=${projectPath})` : ''}`)

  // Validate sessionId — must be strict UUID to prevent path traversal via crafted filenames
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (!UUID_RE.test(sessionId)) {
    log(`LOAD_SESSION: rejected invalid sessionId: ${sessionId}`)
    return []
  }

  try {
    const cwd = projectPath || process.cwd()
    // Validate projectPath — reject null bytes, newlines, non-absolute paths
    if (/[\0\r\n]/.test(cwd) || !cwd.startsWith('/')) {
      log(`LOAD_SESSION: rejected invalid projectPath: ${cwd}`)
      return []
    }
    const encodedPath = cwd.replace(/\//g, '-')
    const filePath = join(homedir(), '.claude', 'projects', encodedPath, `${sessionId}.jsonl`)
    if (!existsSync(filePath)) return []

    const messages: Array<{ role: string; content: string; toolName?: string; timestamp: number }> = []
    await new Promise<void>((resolve) => {
      const rl = createInterface({ input: createReadStream(filePath) })
      rl.on('line', (line: string) => {
        try {
          const obj = JSON.parse(line)
          if (obj.type === 'user') {
            const content = obj.message?.content
            let text = ''
            if (typeof content === 'string') {
              text = content
            } else if (Array.isArray(content)) {
              text = content
                .filter((b: any) => b.type === 'text')
                .map((b: any) => b.text)
                .join('\n')
            }
            if (text) {
              messages.push({ role: 'user', content: text, timestamp: new Date(obj.timestamp).getTime() })
            }
          } else if (obj.type === 'assistant') {
            const content = obj.message?.content
            if (Array.isArray(content)) {
              for (const block of content) {
                if (block.type === 'text' && block.text) {
                  messages.push({ role: 'assistant', content: block.text, timestamp: new Date(obj.timestamp).getTime() })
                } else if (block.type === 'tool_use' && block.name) {
                  messages.push({
                    role: 'tool',
                    content: '',
                    toolName: block.name,
                    timestamp: new Date(obj.timestamp).getTime(),
                  })
                }
              }
            }
          }
        } catch {}
      })
      rl.on('close', () => resolve())
    })
    return messages
  } catch (err) {
    log(`LOAD_SESSION error: ${err}`)
    return []
  }
})

ipcMain.handle(IPC.SELECT_DIRECTORY, async () => {
  if (!mainWindow) return null
  // macOS: activate app so unparented dialog appears on top (not behind other apps).
  // Unparented avoids modal dimming on the transparent overlay.
  // Activation is fine here — user is actively interacting with CLUI.
  if (process.platform === 'darwin') app.focus()
  const options = { properties: ['openDirectory'] as const }
  const result = process.platform === 'darwin'
    ? await dialog.showOpenDialog(options)
    : await dialog.showOpenDialog(mainWindow, options)
  return result.canceled ? null : result.filePaths[0]
})

ipcMain.handle(IPC.OPEN_EXTERNAL, async (_event, url: string) => {
  try {
    // Parse with URL constructor to reject malformed/ambiguous payloads
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    if (!parsed.hostname) return false
    await shell.openExternal(parsed.href)
    return true
  } catch {
    return false
  }
})

ipcMain.handle(IPC.ATTACH_FILES, async () => {
  if (!mainWindow) return null
  // macOS: activate app so unparented dialog appears on top
  if (process.platform === 'darwin') app.focus()
  const options = {
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'All Files', extensions: ['*'] },
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'] },
      { name: 'Code', extensions: ['ts', 'tsx', 'js', 'jsx', 'py', 'rs', 'go', 'md', 'json', 'yaml', 'toml'] },
    ],
  }
  const result = process.platform === 'darwin'
    ? await dialog.showOpenDialog(options)
    : await dialog.showOpenDialog(mainWindow, options)
  if (result.canceled || result.filePaths.length === 0) return null

  const { basename, extname } = require('path')
  const { readFileSync, statSync } = require('fs')

  const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'])
  const mimeMap: Record<string, string> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown',
    '.json': 'application/json', '.yaml': 'text/yaml', '.toml': 'text/toml',
  }

  return result.filePaths.map((fp: string) => {
    const ext = extname(fp).toLowerCase()
    const mime = mimeMap[ext] || 'application/octet-stream'
    const stat = statSync(fp)
    let dataUrl: string | undefined

    // Generate preview data URL for images (max 2MB to keep IPC fast)
    if (IMAGE_EXTS.has(ext) && stat.size < 2 * 1024 * 1024) {
      try {
        const buf = readFileSync(fp)
        dataUrl = `data:${mime};base64,${buf.toString('base64')}`
      } catch {}
    }

    return {
      id: crypto.randomUUID(),
      type: IMAGE_EXTS.has(ext) ? 'image' : 'file',
      name: basename(fp),
      path: fp,
      mimeType: mime,
      dataUrl,
      size: stat.size,
    }
  })
})

ipcMain.handle(IPC.TAKE_SCREENSHOT, async () => {
  if (!mainWindow) return null

  if (SPACES_DEBUG) snapshotWindowState('screenshot pre-hide')
  mainWindow.hide()
  await new Promise((r) => setTimeout(r, 300))

  try {
    const { execSync } = require('child_process')
    const { join } = require('path')
    const { tmpdir } = require('os')
    const { readFileSync, existsSync } = require('fs')

    const timestamp = Date.now()
    const screenshotPath = join(tmpdir(), `clui-screenshot-${timestamp}.png`)

    execSync(`/usr/sbin/screencapture -i "${screenshotPath}"`, {
      timeout: 30000,
      stdio: 'ignore',
    })

    if (!existsSync(screenshotPath)) {
      return null
    }

    // Return structured attachment with data URL preview
    const buf = readFileSync(screenshotPath)
    return {
      id: crypto.randomUUID(),
      type: 'image',
      name: `screenshot ${++screenshotCounter}.png`,
      path: screenshotPath,
      mimeType: 'image/png',
      dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
      size: buf.length,
    }
  } catch {
    return null
  } finally {
    if (mainWindow) {
      mainWindow.show()
      mainWindow.webContents.focus()
    }
    broadcast(IPC.WINDOW_SHOWN)
    if (SPACES_DEBUG) {
      log('[spaces] screenshot restore show+focus')
      snapshotWindowState('screenshot restore immediate')
      setTimeout(() => snapshotWindowState('screenshot restore +200ms'), 200)
    }
  }
})

let pasteCounter = 0
ipcMain.handle(IPC.PASTE_IMAGE, async (_event, dataUrl: string) => {
  try {
    const { writeFileSync } = require('fs')
    const { join } = require('path')
    const { tmpdir } = require('os')

    // Parse data URL: "data:image/png;base64,..."
    const match = dataUrl.match(/^data:(image\/(\w+));base64,(.+)$/)
    if (!match) return null

    const [, mimeType, ext, base64Data] = match
    const buf = Buffer.from(base64Data, 'base64')
    const timestamp = Date.now()
    const filePath = join(tmpdir(), `clui-paste-${timestamp}.${ext}`)
    writeFileSync(filePath, buf)

    return {
      id: crypto.randomUUID(),
      type: 'image',
      name: `pasted image ${++pasteCounter}.${ext}`,
      path: filePath,
      mimeType,
      dataUrl,
      size: buf.length,
    }
  } catch {
    return null
  }
})

ipcMain.handle(IPC.TRANSCRIBE_AUDIO, async (_event, audioBase64: string) => {
  const { writeFileSync, existsSync, unlinkSync, readFileSync } = require('fs')
  const { execFile } = require('child_process')
  const { join, basename } = require('path')
  const { tmpdir } = require('os')

  const startedAt = Date.now()
  const phaseMs: Record<string, number> = {}
  const mark = (name: string, t0: number) => { phaseMs[name] = Date.now() - t0 }

  const tmpWav = join(tmpdir(), `clui-voice-${Date.now()}.wav`)
  try {
    const runExecFile = (bin: string, args: string[], timeout: number): Promise<string> =>
      new Promise((resolve, reject) => {
        execFile(bin, args, { encoding: 'utf-8', timeout }, (err: any, stdout: string, stderr: string) => {
          if (err) {
            const detail = stderr?.trim() || stdout?.trim() || err.message
            reject(new Error(detail))
            return
          }
          resolve(stdout || '')
        })
      })

    let t0 = Date.now()
    const buf = Buffer.from(audioBase64, 'base64')
    writeFileSync(tmpWav, buf)
    mark('decode+write_wav', t0)

    // Find whisper backend in priority order: whisperkit-cli (Apple Silicon CoreML) → whisper-cli (whisper-cpp) → whisper (python)
    t0 = Date.now()
    const candidates = [
      '/opt/homebrew/bin/whisperkit-cli',
      '/usr/local/bin/whisperkit-cli',
      '/opt/homebrew/bin/whisper-cli',
      '/usr/local/bin/whisper-cli',
      '/opt/homebrew/bin/whisper',
      '/usr/local/bin/whisper',
      join(homedir(), '.local/bin/whisper'),
    ]

    let whisperBin = ''
    for (const c of candidates) {
      if (existsSync(c)) { whisperBin = c; break }
    }
    mark('probe_binary_paths', t0)

    if (!whisperBin) {
      t0 = Date.now()
      for (const name of ['whisperkit-cli', 'whisper-cli', 'whisper']) {
        try {
          whisperBin = await runExecFile('/bin/zsh', ['-lc', `whence -p ${name}`], 5000).then((s) => s.trim())
          if (whisperBin) break
        } catch {}
      }
      mark('probe_binary_whence', t0)
    }

    if (!whisperBin) {
      const hint = process.arch === 'arm64'
        ? 'brew install whisperkit-cli   (or: brew install whisper-cpp)'
        : 'brew install whisper-cpp'
      return {
        error: `Whisper not found. Install with:\n  ${hint}`,
        transcript: null,
      }
    }

    const isWhisperKit = whisperBin.includes('whisperkit-cli')
    const isWhisperCpp = !isWhisperKit && whisperBin.includes('whisper-cli')

    log(`Transcribing with: ${whisperBin} (backend: ${isWhisperKit ? 'WhisperKit' : isWhisperCpp ? 'whisper-cpp' : 'Python whisper'})`)

    let output: string
    if (isWhisperKit) {
      // WhisperKit (Apple Silicon CoreML) — auto-downloads models on first run
      // Use --report to produce a JSON file with a top-level "text" field for deterministic parsing
      const reportDir = tmpdir()
      t0 = Date.now()
      output = await runExecFile(
        whisperBin,
        ['transcribe', '--audio-path', tmpWav, '--model', 'tiny', '--without-timestamps', '--skip-special-tokens', '--report', '--report-path', reportDir],
        60000
      )
      mark('whisperkit_transcribe_report', t0)

      // WhisperKit writes <audioFileName>.json (filename without extension)
      const wavBasename = basename(tmpWav, '.wav')
      const reportPath = join(reportDir, `${wavBasename}.json`)
      if (existsSync(reportPath)) {
        try {
          t0 = Date.now()
          const report = JSON.parse(readFileSync(reportPath, 'utf-8'))
          const transcript = (report.text || '').trim()
          mark('whisperkit_parse_report_json', t0)
          try { unlinkSync(reportPath) } catch {}
          // Also clean up .srt that --report creates
          const srtPath = join(reportDir, `${wavBasename}.srt`)
          try { unlinkSync(srtPath) } catch {}
          log(`Transcription timing(ms): ${JSON.stringify({ ...phaseMs, total: Date.now() - startedAt })}`)
          return { error: null, transcript }
        } catch (parseErr: any) {
          log(`WhisperKit JSON parse failed: ${parseErr.message}, falling back to stdout`)
          try { unlinkSync(reportPath) } catch {}
        }
      }

      // Performance fallback: avoid a second full transcription if report file is missing/invalid.
      // Use stdout from the first run to keep latency close to pre-report behavior.
      if (!output || !output.trim()) {
        t0 = Date.now()
        output = await runExecFile(
          whisperBin,
          ['transcribe', '--audio-path', tmpWav, '--model', 'tiny', '--without-timestamps', '--skip-special-tokens'],
          60000
        )
        mark('whisperkit_transcribe_stdout_rerun', t0)
      }
    } else if (isWhisperCpp) {
      // whisper-cpp: whisper-cli -m model -f file --no-timestamps
      // Find model file — prefer multilingual (auto-detect language) over .en (English-only)
      const modelCandidates = [
        join(homedir(), '.local/share/whisper/ggml-base.bin'),
        join(homedir(), '.local/share/whisper/ggml-tiny.bin'),
        '/opt/homebrew/share/whisper-cpp/models/ggml-base.bin',
        '/opt/homebrew/share/whisper-cpp/models/ggml-tiny.bin',
        join(homedir(), '.local/share/whisper/ggml-base.en.bin'),
        join(homedir(), '.local/share/whisper/ggml-tiny.en.bin'),
        '/opt/homebrew/share/whisper-cpp/models/ggml-base.en.bin',
        '/opt/homebrew/share/whisper-cpp/models/ggml-tiny.en.bin',
      ]

      let modelPath = ''
      for (const m of modelCandidates) {
        if (existsSync(m)) { modelPath = m; break }
      }

      if (!modelPath) {
        return {
          error: 'Whisper model not found. Download with:\n  mkdir -p ~/.local/share/whisper && curl -L -o ~/.local/share/whisper/ggml-tiny.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin',
          transcript: null,
        }
      }

      const isEnglishOnly = modelPath.includes('.en.')
      const langFlag = isEnglishOnly ? '-l en' : '-l auto'
      t0 = Date.now()
      output = await runExecFile(
        whisperBin,
        ['-m', modelPath, '-f', tmpWav, '--no-timestamps', '-l', isEnglishOnly ? 'en' : 'auto'],
        30000
      )
      mark('whisper_cpp_transcribe', t0)
    } else {
      // Python whisper
      t0 = Date.now()
      output = await runExecFile(
        whisperBin,
        [tmpWav, '--model', 'tiny', '--output_format', 'txt', '--output_dir', tmpdir()],
        30000
      )
      mark('python_whisper_transcribe', t0)
      // Python whisper writes .txt file
      const txtPath = tmpWav.replace('.wav', '.txt')
      if (existsSync(txtPath)) {
        t0 = Date.now()
        const transcript = readFileSync(txtPath, 'utf-8').trim()
        mark('python_whisper_read_txt', t0)
        try { unlinkSync(txtPath) } catch {}
        log(`Transcription timing(ms): ${JSON.stringify({ ...phaseMs, total: Date.now() - startedAt })}`)
        return { error: null, transcript }
      }
      // File not created — Python whisper failed silently
      return {
        error: `Whisper output file not found at ${txtPath}. Check disk space and permissions.`,
        transcript: null,
      }
    }

    // WhisperKit (stdout fallback) and whisper-cpp print to stdout directly
    // Strip timestamp patterns and known hallucination outputs
    const HALLUCINATIONS = /^\s*(\[BLANK_AUDIO\]|you\.?|thank you\.?|thanks\.?)\s*$/i
    const transcript = output
      .replace(/\[[\d:.]+\s*-->\s*[\d:.]+\]\s*/g, '')
      .trim()

    if (HALLUCINATIONS.test(transcript)) {
      log(`Transcription timing(ms): ${JSON.stringify({ ...phaseMs, total: Date.now() - startedAt })}`)
      return { error: null, transcript: '' }
    }

    log(`Transcription timing(ms): ${JSON.stringify({ ...phaseMs, total: Date.now() - startedAt })}`)
    return { error: null, transcript: transcript || '' }
  } catch (err: any) {
    log(`Transcription error: ${err.message}`)
    log(`Transcription timing(ms): ${JSON.stringify({ ...phaseMs, total: Date.now() - startedAt, failed: true })}`)
    return {
      error: `Transcription failed: ${err.message}`,
      transcript: null,
    }
  } finally {
    try { unlinkSync(tmpWav) } catch {}
  }
})

// ─── Text-to-speech (edge-tts + afplay) ───
//
// Single playback at a time. A new SPEAK_TEXT call cancels the previous one.
// edge-tts writes an mp3 to a temp file, then afplay plays it; both pids are
// tracked so STOP_SPEAKING can kill them.
let ttsSynth: import('child_process').ChildProcess | null = null
let ttsPlay: import('child_process').ChildProcess | null = null
let ttsTmpFile: string | null = null

function stopTtsNow(): void {
  try { ttsPlay?.kill('SIGTERM') } catch {}
  try { ttsSynth?.kill('SIGTERM') } catch {}
  ttsPlay = null
  ttsSynth = null
  if (ttsTmpFile) {
    try { require('fs').unlinkSync(ttsTmpFile) } catch {}
    ttsTmpFile = null
  }
}

ipcMain.handle(IPC.STOP_SPEAKING, () => {
  stopTtsNow()
})

ipcMain.handle(IPC.SPEAK_TEXT, async (_event, arg: { text: string; voice?: string } | string): Promise<{ ok: boolean; error?: string }> => {
  const text = typeof arg === 'string' ? arg : arg.text
  const voice = (typeof arg === 'object' && arg.voice) || 'en-GB-RyanNeural'
  const { spawn } = require('child_process')
  const { tmpdir } = require('os')
  const { existsSync } = require('fs')
  const { join } = require('path')

  stopTtsNow()

  if (!text || !text.trim()) {
    return { ok: false, error: 'Empty text' }
  }

  const edgeCandidates = [
    '/Library/Frameworks/Python.framework/Versions/3.13/bin/edge-tts',
    '/opt/homebrew/bin/edge-tts',
    '/usr/local/bin/edge-tts',
    join(homedir(), '.local/bin/edge-tts'),
  ]
  let edgeBin = ''
  for (const c of edgeCandidates) {
    if (existsSync(c)) { edgeBin = c; break }
  }
  if (!edgeBin) {
    return { ok: false, error: 'edge-tts not found. Install with: pip install edge-tts' }
  }

  const mp3 = join(tmpdir(), `clui-tts-${Date.now()}.mp3`)
  ttsTmpFile = mp3

  // Strip markdown artefacts that read aloud poorly (backticks, asterisks, headings, link syntax).
  const clean = text
    .replace(/```[\s\S]*?```/g, ' code block ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 20000)

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(edgeBin, ['--voice', voice, '--text', clean, '--write-media', mp3], { stdio: ['ignore', 'ignore', 'pipe'] })
      ttsSynth = child
      let stderr = ''
      child.stderr?.on('data', (d: Buffer) => { stderr += d.toString() })
      child.on('error', (err: Error) => reject(err))
      child.on('close', (code: number | null) => {
        if (ttsSynth !== child) return reject(new Error('cancelled'))
        ttsSynth = null
        if (code === 0 && existsSync(mp3)) resolve()
        else reject(new Error(stderr.trim() || `edge-tts exited with code ${code}`))
      })
    })

    const play = spawn('/usr/bin/afplay', [mp3], { stdio: 'ignore' })
    ttsPlay = play
    play.on('close', () => {
      if (ttsPlay === play) {
        ttsPlay = null
        if (ttsTmpFile === mp3) {
          try { require('fs').unlinkSync(mp3) } catch {}
          ttsTmpFile = null
        }
      }
    })

    return { ok: true }
  } catch (err: any) {
    stopTtsNow()
    return { ok: false, error: err.message || 'TTS failed' }
  }
})

// ─── Skill discovery ──────────────────────────────────────────────────────
//
// The CLI's init `skills` field is incomplete. Enumerate the truth from disk:
//   ~/.claude/skills/<Name>/SKILL.md   (frontmatter: name, description)
//   ~/.claude/commands/<name>.md       (frontmatter: description)
//   ~/.claude/plugins/<marketplace>/<plugin>/skills/<Name>/SKILL.md (plugin skills)
//
function parseFrontmatter(text: string): Record<string, string> {
  const m = text.match(/^---\s*\n([\s\S]*?)\n---/)
  if (!m) return {}
  const out: Record<string, string> = {}
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/)
    if (!kv) continue
    let v = kv[2].trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1)
    }
    out[kv[1]] = v
  }
  return out
}

function shortDescription(full: string): string {
  if (!full) return ''
  // Strip the trigger-bait suffixes so the tooltip stays readable.
  let s = full.split(/\.\s+USE WHEN|USE WHEN/)[0].trim()
  s = s.split(/\.\s+Do NOT trigger|\.\s+Also trigger/)[0].trim()
  s = s.replace(/\s+/g, ' ')
  if (s.length > 140) s = s.slice(0, 137).trimEnd() + '…'
  return s
}

ipcMain.handle(IPC.READING_LOAD_SUMMARIES, (_event, slug: string) => {
  try { return readingLoadSummaries(slug) } catch (e) { log(`reading-load-summaries: ${String(e)}`); return { version: 1, book: slug, chapters: [] } }
})

ipcMain.handle(IPC.READING_DELETE_BOOK, (_event, slug: string) => {
  try { readingDeleteBook(slug); return { ok: true } } catch (e) { return { ok: false, error: String(e) } }
})

ipcMain.handle(IPC.READING_LIBRARY, () => {
  try { return readingListBooksWithProgress() } catch (e) { log(`reading-library: ${String(e)}`); return [] }
})

ipcMain.handle(IPC.READING_PICK_EPUB, async () => {
  const win = readingWindow ?? mainWindow ?? appWindow
  if (!win) return null
  const result = await dialog.showOpenDialog(win, {
    title: 'Pick an EPUB',
    properties: ['openFile'],
    filters: [{ name: 'EPUB', extensions: ['epub'] }, { name: 'All', extensions: ['*'] }],
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
})

/**
 * Add-book pipeline: spawn book-to-reading to convert the EPUB to
 * chapterised markdown, then spawn preannotate-chapter.mjs --all.
 * Streams READING_ADD_BOOK_PROGRESS events for each stage so the
 * renderer can show a loading screen. Returns the new book's slug on
 * success (already in the library).
 */
ipcMain.handle(IPC.READING_ADD_BOOK, async (
  _event,
  opts: { epubPath: string; title: string; author: string; slug: string },
) => {
  const { epubPath, title, author, slug } = opts
  if (!epubPath || !title || !author || !slug) {
    return { slug: '', error: 'missing required fields' }
  }
  if (!/^[a-z0-9-]+$/.test(slug)) {
    return { slug: '', error: 'slug must be kebab-case (a-z, 0-9, -)' }
  }

  const emit = (evt: { stage: string; message?: string; current?: number; total?: number; error?: string }) => {
    broadcast(IPC.READING_ADD_BOOK_PROGRESS, evt)
  }

  const scriptsDir = join(__dirname, '../../scripts')
  const bookToReading = join(scriptsDir, 'book-to-reading.mjs')
  const preannotate = join(scriptsDir, 'preannotate-chapter.mjs')

  // Stage 1: EPUB → markdown chapters.
  emit({ stage: 'converting', message: 'Converting EPUB to markdown via pandoc…' })
  try {
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const child = spawn('node', [
        bookToReading,
        '--epub', epubPath,
        '--slug', slug,
        '--title', title,
        '--author', author,
      ], { stdio: ['ignore', 'pipe', 'pipe'] })
      let stderrTail = ''
      child.stdout.on('data', (d) => {
        const text = d.toString()
        // book-to-reading emits "Wrote: …" lines per chapter.
        for (const line of text.split('\n')) {
          const m = line.match(/Wrote chapter (\d+)/i) || line.match(/ch-(\d+)\.md/)
          if (m) emit({ stage: 'splitting', message: `Split chapter ${parseInt(m[1], 10)}` })
        }
      })
      child.stderr.on('data', (d) => { stderrTail += d.toString() })
      child.on('error', rejectPromise)
      child.on('close', (code) => {
        if (code === 0) resolvePromise()
        else rejectPromise(new Error(`book-to-reading exited ${code}: ${stderrTail.slice(-400)}`))
      })
    })
  } catch (e) {
    const msg = (e as Error).message
    emit({ stage: 'failed', error: msg })
    return { slug: '', error: msg }
  }

  // Stage 2: read manifest so we know how many chapters we're about to preannotate.
  let totalChapters = 0
  try {
    const manifest = readingLoadBook(slug).manifest as { chapters?: Array<unknown> }
    totalChapters = Array.isArray(manifest.chapters) ? manifest.chapters.length : 0
  } catch {
    const msg = 'manifest not produced by book-to-reading'
    emit({ stage: 'failed', error: msg })
    return { slug: '', error: msg }
  }
  emit({ stage: 'split_complete', total: totalChapters, message: `${totalChapters} chapters ready to annotate.` })

  // Stage 3: pre-annotate every chapter, emitting per-chapter progress
  // parsed from the script's stderr.
  emit({ stage: 'annotating', current: 0, total: totalChapters, message: 'Claude is pre-annotating the book…' })
  try {
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const child = spawn('node', [preannotate, '--book', slug, '--all', '--replace'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stderrTail = ''
      let completed = 0
      let currentChapter = 0
      child.stderr.on('data', (d) => {
        const text = d.toString()
        stderrTail += text
        // `pre-annotating ch-NN` fires when a chapter STARTS. Don't bump
        // completed; show "working on chapter N" in the message.
        const startMatch = text.match(/pre-annotating ch-(\d+)/)
        if (startMatch) {
          currentChapter = parseInt(startMatch[1], 10)
          emit({
            stage: 'annotating',
            current: completed,
            total: totalChapters,
            message: `Pre-annotating chapter ${currentChapter} of ${totalChapters}…`,
          })
        }
        // `wrote N annotations` fires on successful completion of a chapter.
        // THIS is when we bump `completed` — now we have real signal for ETA.
        const doneMatch = text.match(/wrote (\d+) annotations/)
        if (doneMatch) {
          completed = currentChapter
          emit({
            stage: 'annotating',
            current: completed,
            total: totalChapters,
            message: `Chapter ${currentChapter} done (+${parseInt(doneMatch[1], 10)} annotations)`,
          })
        }
      })
      child.on('error', rejectPromise)
      child.on('close', (code) => {
        if (code === 0) resolvePromise()
        else rejectPromise(new Error(`preannotate exited ${code}: ${stderrTail.slice(-400)}`))
      })
    })
  } catch (e) {
    const msg = (e as Error).message
    emit({ stage: 'failed', error: msg })
    return { slug: '', error: msg }
  }

  emit({ stage: 'ready', message: `${title} is ready to read.` })
  return { slug }
})

/**
 * Distil the session's annotations into wiki/references/<slug>.md.
 * Appends a new section with today's date listing highlights, Claude
 * notes, and reply threads.
 */
ipcMain.handle(IPC.READING_DISTIL_TO_WIKI, async (_event, slug: string) => {
  if (!/^[a-z0-9-]+$/.test(slug)) return { ok: false, error: 'bad slug' }
  try {
    const { book } = readingLoadBook(slug)
    const annotations = readingLoadAnnotations(slug).annotations as Array<{
      paragraph_id: string
      type: string
      register?: string
      source?: string
      claude_note?: string
      note?: string
      text_span?: { excerpt?: string }
      thread?: Array<{ role: string; text: string }>
      wiki_links?: string[]
    }>

    const today = new Date().toISOString().slice(0, 10)
    const highlights = annotations.filter((a) => a.type === 'highlight' || a.source === 'lee')
    const claudeNotes = annotations.filter((a) => a.type === 'margin-pin' && a.source === 'claude-preannotation')
    const threads = annotations.filter((a) => Array.isArray(a.thread) && a.thread.length > 0)

    const lines: string[] = []
    lines.push(`\n## [${today}] Reading session — Marginalia\n`)
    if (highlights.length) {
      lines.push(`### Highlights (${highlights.length})`)
      for (const h of highlights) {
        const ex = h.text_span?.excerpt ?? ''
        const note = (h.note ?? '').trim()
        lines.push(`- *${h.paragraph_id}*: "${ex}"${note ? ` — ${note}` : ''}`)
      }
      lines.push('')
    }
    if (threads.length) {
      lines.push(`### Exchanges (${threads.length})`)
      for (const t of threads) {
        const ex = t.text_span?.excerpt ?? ''
        lines.push(`- **${t.paragraph_id}** — "${ex}"`)
        for (const turn of t.thread ?? []) {
          if (!turn.text) continue
          lines.push(`    - _${turn.role === 'lee' ? 'Lee' : 'Claude'}:_ ${turn.text.replace(/\n+/g, ' ').trim()}`)
        }
      }
      lines.push('')
    }
    if (claudeNotes.length) {
      const topRegisters = new Map<string, number>()
      for (const n of claudeNotes) {
        const reg = n.register ?? 'scholarly'
        topRegisters.set(reg, (topRegisters.get(reg) ?? 0) + 1)
      }
      lines.push(`### Marginalia register mix`)
      for (const [reg, n] of topRegisters.entries()) {
        lines.push(`- ${reg}: ${n}`)
      }
      lines.push('')
    }

    const wikiRef = (book.wiki_reference as string | undefined) ?? `wiki/references/${slug}.md`
    const wikiPath = resolve(join(homedir(), 'SecondBrain', wikiRef.replace(/^~/, '')))
    const { appendFileSync, existsSync: exists, readFileSync: read, writeFileSync: write } = require('node:fs') as typeof import('node:fs')
    if (!exists(wikiPath)) {
      write(wikiPath, `---\ntitle: ${book.title ?? slug}\ntype: reference\ncreated: ${today}\nupdated: ${today}\nsources: []\ntags: [book]\n---\n\n## Summary\n(Bookshelf entry; filled in by Marginalia session flow-back.)\n`)
    }
    appendFileSync(wikiPath, lines.join('\n'))
    // Bump `updated:` frontmatter
    try {
      const src = read(wikiPath, 'utf8')
      const bumped = src.replace(/^updated:\s*\d{4}-\d{2}-\d{2}\s*$/m, `updated: ${today}`)
      if (bumped !== src) write(wikiPath, bumped)
    } catch {}
    return { ok: true, path: wikiPath }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
})

ipcMain.handle(IPC.READING_LIST_BOOKS, () => {
  try { return readingListBooks() } catch (e) { log(`reading-list-books: ${String(e)}`); return [] }
})
ipcMain.handle(IPC.READING_LOAD_BOOK, (_event, slug: string) => {
  try { return readingLoadBook(slug) } catch (e) { log(`reading-load-book: ${String(e)}`); throw e }
})
ipcMain.handle(IPC.READING_LOAD_CHAPTER, (_event, { slug, file }: { slug: string; file: string }) => {
  try { return readingLoadChapter(slug, file) } catch (e) { log(`reading-load-chapter: ${String(e)}`); throw e }
})
ipcMain.handle(IPC.READING_APPEND_SESSION, (_event, { slug, entry }: { slug: string; entry: Record<string, unknown> }) => {
  try { readingAppendSession(slug, entry); return { ok: true } } catch (e) { log(`reading-append-session: ${String(e)}`); return { ok: false, error: String(e) } }
})
ipcMain.handle(IPC.READING_LOAD_ANNOTATIONS, (_event, slug: string) => {
  try { return readingLoadAnnotations(slug) } catch (e) { log(`reading-load-annotations: ${String(e)}`); throw e }
})
ipcMain.handle(IPC.READING_SAVE_ANNOTATIONS, (_event, { slug, data, loadedAt }: { slug: string; data: AnnotationsFile; loadedAt?: string }) => {
  try { readingSaveAnnotations(slug, data, loadedAt); return { ok: true } } catch (e) { log(`reading-save-annotations: ${String(e)}`); return { ok: false, error: String(e) } }
})

ipcMain.handle(IPC.LIST_SKILLS, async () => {
  const { readdirSync, readFileSync, existsSync, statSync } = require('fs')
  const { join } = require('path')
  const claudeDir = join(homedir(), '.claude')
  const out: Array<{ name: string; description: string; kind: 'skill' | 'command' }> = []
  const seen = new Set<string>()

  const addSkill = (name: string, desc: string, kind: 'skill' | 'command') => {
    if (!name || seen.has(name)) return
    seen.add(name)
    out.push({ name, description: shortDescription(desc), kind })
  }

  // ~/.claude/skills/<Name>/SKILL.md
  const skillsDir = join(claudeDir, 'skills')
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir)) {
      const skillMd = join(skillsDir, entry, 'SKILL.md')
      if (!existsSync(skillMd)) continue
      try {
        const fm = parseFrontmatter(readFileSync(skillMd, 'utf-8'))
        const name = fm.name || entry
        addSkill(name, fm.description || '', 'skill')
      } catch {}
    }
  }

  // ~/.claude/commands/<name>.md
  const commandsDir = join(claudeDir, 'commands')
  if (existsSync(commandsDir)) {
    for (const file of readdirSync(commandsDir)) {
      if (!file.endsWith('.md')) continue
      try {
        const fm = parseFrontmatter(readFileSync(join(commandsDir, file), 'utf-8'))
        const name = file.replace(/\.md$/, '')
        addSkill(name, fm.description || '', 'command')
      } catch {}
    }
  }

  // ~/.claude/plugins/**/skills/<Name>/SKILL.md
  const pluginsRoot = join(claudeDir, 'plugins')
  if (existsSync(pluginsRoot)) {
    const walk = (dir: string, depth: number) => {
      if (depth > 5) return
      let entries: string[] = []
      try { entries = readdirSync(dir) } catch { return }
      for (const e of entries) {
        const p = join(dir, e)
        let st
        try { st = statSync(p) } catch { continue }
        if (!st.isDirectory()) continue
        const skillMd = join(p, 'SKILL.md')
        if (existsSync(skillMd)) {
          try {
            const fm = parseFrontmatter(readFileSync(skillMd, 'utf-8'))
            const name = fm.name || e
            addSkill(name, fm.description || '', 'skill')
          } catch {}
        } else {
          walk(p, depth + 1)
        }
      }
    }
    walk(pluginsRoot, 0)
  }

  out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  return out
})

ipcMain.handle(IPC.GET_DIAGNOSTICS, () => {
  const { readFileSync, existsSync } = require('fs')
  const health = controlPlane.getHealth()

  let recentLogs = ''
  if (existsSync(LOG_FILE)) {
    try {
      const content = readFileSync(LOG_FILE, 'utf-8')
      const lines = content.split('\n')
      recentLogs = lines.slice(-100).join('\n')
    } catch {}
  }

  return {
    health,
    logPath: LOG_FILE,
    recentLogs,
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    appVersion: app.getVersion(),
    transport: INTERACTIVE_PTY ? 'pty' : 'stream-json',
  }
})

ipcMain.handle(IPC.OPEN_IN_TERMINAL, (_event, arg: string | null | { sessionId?: string | null; projectPath?: string }) => {
  const { execFile } = require('child_process')
  const claudeBin = 'claude'

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

  // Support both old (string) and new ({ sessionId, projectPath }) calling convention
  let sessionId: string | null = null
  let projectPath: string = process.cwd()
  if (typeof arg === 'string') {
    sessionId = arg
  } else if (arg && typeof arg === 'object') {
    sessionId = arg.sessionId ?? null
    projectPath = arg.projectPath && arg.projectPath !== '~' ? arg.projectPath : process.cwd()
  }

  // Validate sessionId — must be a strict UUID to prevent injection into the shell command
  if (sessionId && !UUID_RE.test(sessionId)) {
    log(`OPEN_IN_TERMINAL: rejected invalid sessionId: ${sessionId}`)
    return false
  }

  // Sanitize projectPath — reject null bytes, newlines, and non-absolute paths
  if (/[\0\r\n]/.test(projectPath) || !projectPath.startsWith('/')) {
    log(`OPEN_IN_TERMINAL: rejected invalid projectPath: ${projectPath}`)
    return false
  }

  // Shell-safe single-quote escaping: replace ' with '\'' (end quote, escaped literal quote, reopen quote)
  // Single quotes block all shell expansion ($, `, \, etc.) — unlike double quotes which allow $() and backticks
  const shellSingleQuote = (s: string): string => "'" + s.replace(/'/g, "'\\''") + "'"
  // AppleScript string escaping: backslashes doubled, double quotes escaped
  const escapeAppleScript = (s: string): string => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')

  const safeDir = escapeAppleScript(shellSingleQuote(projectPath))

  let cmd: string
  if (sessionId) {
    // sessionId is UUID-validated above, safe to embed directly
    cmd = `cd ${safeDir} && ${claudeBin} --resume ${sessionId}`
  } else {
    cmd = `cd ${safeDir} && ${claudeBin}`
  }

  const script = `tell application "Terminal"
  activate
  do script "${cmd}"
end tell`

  try {
    execFile('/usr/bin/osascript', ['-e', script], (err: Error | null) => {
      if (err) log(`Failed to open terminal: ${err.message}`)
      else log(`Opened terminal with: ${cmd}`)
    })
    return true
  } catch (err: unknown) {
    log(`Failed to open terminal: ${err}`)
    return false
  }
})

// ─── Marketplace IPC ───

ipcMain.handle(IPC.MARKETPLACE_FETCH, async (_event, { forceRefresh } = {}) => {
  log('IPC MARKETPLACE_FETCH')
  return fetchCatalog(forceRefresh)
})

ipcMain.handle(IPC.MARKETPLACE_INSTALLED, async () => {
  log('IPC MARKETPLACE_INSTALLED')
  return listInstalled()
})

ipcMain.handle(IPC.MARKETPLACE_INSTALL, async (_event, { repo, pluginName, marketplace, sourcePath, isSkillMd }: { repo: string; pluginName: string; marketplace: string; sourcePath?: string; isSkillMd?: boolean }) => {
  log(`IPC MARKETPLACE_INSTALL: ${pluginName} from ${repo} (isSkillMd=${isSkillMd})`)
  return installPlugin(repo, pluginName, marketplace, sourcePath, isSkillMd)
})

ipcMain.handle(IPC.MARKETPLACE_UNINSTALL, async (_event, { pluginName }: { pluginName: string }) => {
  log(`IPC MARKETPLACE_UNINSTALL: ${pluginName}`)
  return uninstallPlugin(pluginName)
})

// ─── Theme Detection ───

ipcMain.handle(IPC.GET_THEME, () => {
  return { isDark: nativeTheme.shouldUseDarkColors }
})

nativeTheme.on('updated', () => {
  broadcast(IPC.THEME_CHANGED, nativeTheme.shouldUseDarkColors)
})

// ─── Permission Preflight ───
// Request all required macOS permissions upfront on first launch so the user
// is never interrupted mid-session by a permission prompt.

async function requestPermissions(): Promise<void> {
  if (process.platform !== 'darwin') return

  // ── Microphone (for voice input via Whisper) ──
  try {
    const micStatus = systemPreferences.getMediaAccessStatus('microphone')
    if (micStatus === 'not-determined') {
      await systemPreferences.askForMediaAccess('microphone')
    }
  } catch (err: any) {
    log(`Permission preflight: microphone check failed — ${err.message}`)
  }

  // ── Accessibility (for global ⌥+Space shortcut) ──
  // globalShortcut works without it on modern macOS; Cmd+Shift+K is always the fallback.
  // Screen Recording: not requested upfront — macOS 15 Sequoia shows an alarming
  // "bypass private window picker" dialog. Let the OS prompt naturally if/when
  // the screenshot feature is actually used.
}

// ─── App Lifecycle ───

app.whenReady().then(async () => {
  // macOS: become an accessory app. Accessory apps can have key windows (keyboard works)
  // without deactivating the currently active app (hover preserved in browsers).
  // This is how Spotlight, Alfred, Raycast work.
  if (process.platform === 'darwin' && app.dock) {
    app.dock.hide()
  }

  // Request permissions upfront so the user is never interrupted mid-session.
  await requestPermissions()

  installContentSecurityPolicy()

  // Skill provisioning — non-blocking, streams status to renderer
  ensureSkills((status: SkillStatus) => {
    log(`Skill ${status.name}: ${status.state}${status.error ? ` — ${status.error}` : ''}`)
    broadcast(IPC.SKILL_STATUS, status)
  }).catch((err: Error) => log(`Skill provisioning error: ${err.message}`))

  createWindow()
  snapshotWindowState('after createWindow')

  // Launch behaviour: show the full app window by default so clicking the
  // Dock/Spotlight icon gives Lee the "proper" window. The pill stays hidden
  // in the background ready for ⌥+Space.
  createAppWindow()

  if (SPACES_DEBUG) {
    mainWindow?.on('show', () => snapshotWindowState('event window show'))
    mainWindow?.on('hide', () => snapshotWindowState('event window hide'))
    mainWindow?.on('focus', () => snapshotWindowState('event window focus'))
    mainWindow?.on('blur', () => snapshotWindowState('event window blur'))
    mainWindow?.webContents.on('focus', () => snapshotWindowState('event webContents focus'))
    mainWindow?.webContents.on('blur', () => snapshotWindowState('event webContents blur'))

    app.on('browser-window-focus', () => snapshotWindowState('event app browser-window-focus'))
    app.on('browser-window-blur', () => snapshotWindowState('event app browser-window-blur'))

    screen.on('display-added', (_e, display) => {
      log(`[spaces] event display-added id=${display.id}`)
      snapshotWindowState('event display-added')
    })
    screen.on('display-removed', (_e, display) => {
      log(`[spaces] event display-removed id=${display.id}`)
      snapshotWindowState('event display-removed')
    })
    screen.on('display-metrics-changed', (_e, display, changedMetrics) => {
      log(`[spaces] event display-metrics-changed id=${display.id} changed=${changedMetrics.join(',')}`)
      snapshotWindowState('event display-metrics-changed')
    })
  }


  // Primary: Option+Space (2 keys, doesn't conflict with shell)
  // Fallback: Cmd+Shift+K kept as secondary shortcut
  const registered = globalShortcut.register('Alt+Space', () => toggleWindow('shortcut Alt+Space'))
  if (!registered) {
    log('Alt+Space shortcut registration failed — macOS input sources may claim it')
  }
  globalShortcut.register('CommandOrControl+Shift+K', () => toggleWindow('shortcut Cmd/Ctrl+Shift+K'))
  globalShortcut.register('Alt+Shift+Space', () => toggleAppWindow())
  globalShortcut.register('Alt+Shift+R', () => toggleReadingWindow())

  const trayIconPath = join(__dirname, '../../resources/trayTemplate.png')
  const trayIcon = nativeImage.createFromPath(trayIconPath)
  trayIcon.setTemplateImage(true)
  tray = new Tray(trayIcon)
  tray.setToolTip('Clui CC — Claude Code UI')
  tray.on('click', () => toggleWindow('tray click'))
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show Overlay', accelerator: 'Alt+Space', click: () => showWindow('tray menu') },
      { label: 'Open App Window', accelerator: 'Alt+Shift+Space', click: () => toggleAppWindow() },
      { label: 'Open Reading Window', accelerator: 'Alt+Shift+R', click: () => toggleReadingWindow() },
      { type: 'separator' },
      { label: 'Quit', click: () => { app.quit() } },
    ])
  )

  // app 'activate' fires when macOS brings the app to the foreground (e.g. after
  // webContents.focus() triggers applicationDidBecomeActive on some macOS versions).
  // Using showWindow here instead of toggleWindow prevents the re-entry race where
  // a summon immediately hides itself because activate fires mid-show.
  // Dock-icon click / cmd-tab summons the full app window by default.
  // If it doesn't exist (user quit it), recreate it.
  app.on('activate', () => {
    if (appWindow && !appWindow.isDestroyed()) {
      appWindow.show()
      appWindow.focus()
    } else {
      createAppWindow()
    }
  })
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  controlPlane.shutdown()
  flushLogs()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
