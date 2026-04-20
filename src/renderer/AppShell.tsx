import React, { useCallback, useEffect } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Paperclip, Camera, HeadCircuit } from '@phosphor-icons/react'
import { TabStrip } from './components/TabStrip'
import { ConversationView } from './components/ConversationView'
import { InputBar } from './components/InputBar'
import { StatusBar } from './components/StatusBar'
import { MarketplacePanel } from './components/MarketplacePanel'
import { PopoverLayerProvider } from './components/PopoverLayer'
import { useClaudeEvents } from './hooks/useClaudeEvents'
import { useHealthReconciliation } from './hooks/useHealthReconciliation'
import { useSessionStore } from './stores/sessionStore'
import { useColors, useThemeStore } from './theme'

/**
 * Full-window "app mode" shell. Reuses the same components as the pill
 * overlay but with a standard macOS window layout — resizable, dockable,
 * lives in Cmd+Tab.
 */
export default function AppShell() {
  useClaudeEvents()
  useHealthReconciliation()

  const colors = useColors()
  const setSystemTheme = useThemeStore((s) => s.setSystemTheme)
  const setExpandedUI = useThemeStore((s) => s.setExpandedUI)
  const activeTabStatus = useSessionStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.status)
  const addAttachments = useSessionStore((s) => s.addAttachments)
  const marketplaceOpen = useSessionStore((s) => s.marketplaceOpen)
  const isRunning = activeTabStatus === 'running' || activeTabStatus === 'connecting'

  // Force-expanded content in app mode — the pill's "collapse" concept is meaningless here.
  useEffect(() => {
    setExpandedUI(true)
  }, [setExpandedUI])

  useEffect(() => {
    window.clui.getTheme().then(({ isDark }) => setSystemTheme(isDark)).catch(() => {})
    const unsub = window.clui.onThemeChange((isDark) => setSystemTheme(isDark))
    return unsub
  }, [setSystemTheme])

  useEffect(() => {
    useSessionStore.getState().loadAvailableSkills()
    useSessionStore.getState().initStaticInfo().then(() => {
      const info = useSessionStore.getState().staticInfo
      const homeDir = info?.homePath || '~'
      const projectDir = info?.projectPath || homeDir
      const hasProjectDefault = projectDir !== homeDir
      const tab = useSessionStore.getState().tabs[0]
      if (tab) {
        useSessionStore.setState((s) => ({
          tabs: s.tabs.map((t, i) =>
            i === 0
              ? { ...t, workingDirectory: projectDir, hasChosenDirectory: hasProjectDefault }
              : t,
          ),
        }))
        window.clui.createTab().then(({ tabId }) => {
          useSessionStore.setState((s) => ({
            tabs: s.tabs.map((t, i) => (i === 0 ? { ...t, id: tabId } : t)),
            activeTabId: tabId,
          }))
        }).catch(() => {})
      }
    })
  }, [])

  const handleScreenshot = useCallback(async () => {
    const result = await window.clui.takeScreenshot()
    if (!result) return
    addAttachments([result])
  }, [addAttachments])

  const handleAttachFile = useCallback(async () => {
    const files = await window.clui.attachFiles()
    if (!files || files.length === 0) return
    addAttachments(files)
  }, [addAttachments])

  return (
    <PopoverLayerProvider>
      <div
        className="h-screen w-screen flex flex-col"
        style={{ background: colors.containerBg, color: colors.textPrimary }}
      >
        {/* macOS hiddenInset chrome — this strip gives traffic lights room to breathe */}
        <div
          data-clui-ui
          className="shrink-0 flex items-center justify-between"
          style={{
            height: 44,
            paddingLeft: 84,
            paddingRight: 16,
            borderBottom: `1px solid ${colors.containerBorder}`,
            WebkitAppRegion: 'drag',
          } as React.CSSProperties}
        >
          <div style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties} className="flex-1 min-w-0">
            <TabStrip />
          </div>
        </div>

        {/* Marketplace overlay — floats above conversation when open */}
        <AnimatePresence initial={false}>
          {marketplaceOpen && (
            <motion.div
              data-clui-ui
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.18, ease: [0.4, 0, 0.1, 1] }}
              className="absolute inset-x-0 flex justify-center px-6 pointer-events-none"
              style={{ top: 56, zIndex: 30 }}
            >
              <div
                data-clui-ui
                className="glass-surface overflow-hidden pointer-events-auto"
                style={{
                  width: 'min(760px, 100%)',
                  maxHeight: 'calc(100vh - 180px)',
                  borderRadius: 20,
                }}
              >
                <MarketplacePanel />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Conversation — grows to fill available space */}
        <div className="flex-1 overflow-hidden flex justify-center">
          <div
            data-clui-ui
            className="flex flex-col w-full no-drag"
            style={{ maxWidth: 880, paddingLeft: 24, paddingRight: 24 }}
          >
            <div className="flex-1 overflow-hidden">
              <ConversationView />
            </div>
            <StatusBar />
          </div>
        </div>

        {/* Footer input row */}
        <div className="shrink-0 flex justify-center" style={{ paddingBottom: 18 }}>
          <div
            data-clui-ui
            className="w-full no-drag flex items-end gap-3"
            style={{ maxWidth: 880, paddingLeft: 24, paddingRight: 24 }}
          >
            {/* Action circles — inline left of the input pill */}
            <div className="flex gap-2 pb-1">
              <button
                className="glass-surface flex items-center justify-center"
                title="Attach file"
                onClick={handleAttachFile}
                disabled={isRunning}
                style={{
                  width: 44, height: 44, borderRadius: 22,
                  color: colors.textTertiary,
                  opacity: isRunning ? 0.4 : 1,
                  cursor: isRunning ? 'default' : 'pointer',
                }}
              >
                <Paperclip size={17} />
              </button>
              <button
                className="glass-surface flex items-center justify-center"
                title="Take screenshot"
                onClick={handleScreenshot}
                disabled={isRunning}
                style={{
                  width: 44, height: 44, borderRadius: 22,
                  color: colors.textTertiary,
                  opacity: isRunning ? 0.4 : 1,
                  cursor: isRunning ? 'default' : 'pointer',
                }}
              >
                <Camera size={17} />
              </button>
              <button
                className="glass-surface flex items-center justify-center"
                title="Skills & Plugins"
                onClick={() => useSessionStore.getState().toggleMarketplace()}
                disabled={isRunning}
                style={{
                  width: 44, height: 44, borderRadius: 22,
                  color: colors.textTertiary,
                  opacity: isRunning ? 0.4 : 1,
                  cursor: isRunning ? 'default' : 'pointer',
                }}
              >
                <HeadCircuit size={17} />
              </button>
            </div>

            {/* Input pill */}
            <div
              data-clui-ui
              className="glass-surface flex-1"
              style={{
                minHeight: 50,
                borderRadius: 25,
                padding: '0 6px 0 16px',
                background: colors.inputPillBg,
              }}
            >
              <InputBar />
            </div>
          </div>
        </div>
      </div>
    </PopoverLayerProvider>
  )
}
