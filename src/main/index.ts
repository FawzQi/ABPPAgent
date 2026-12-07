import { app, BrowserWindow, shell } from 'electron'
import path from 'node:path'
import { registerIpcHandlers } from './ipc'
import { closeAllWebChatWindows } from './services/web-chat/web-chat-service'
import { installWebChatUserAgent, plainChromeUserAgent, setHostWindow } from './services/web-chat/window-manager'
import { AgentOrchestrator } from './services/agent/orchestrator'
import { SessionRepository } from './services/db/repository'

// Strip automation flags so web LLM sites don't flag navigator.webdriver
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')

// Popup windows take this UA before any per-window override can run, which is
// what Google's OAuth sign-in requires (see installWebChatUserAgent).
installWebChatUserAgent()

let mainWindow: BrowserWindow | null = null

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 700,
    backgroundColor: '#16181d', // matches surface token
    show: false,
    autoHideMenuBar: true,
    title: 'ABPPAgent - Autonomous Web-Chat Coding Agent',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  // The app-wide fallback is Firefox so Google OAuth popups can sign in; pin
  // the UI window itself so the renderer keeps presenting as Chrome.
  win.webContents.setUserAgent(plainChromeUserAgent())

  win.on('ready-to-show', () => {
    win.show()
  })

  win.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // HMR for renderer base on electron-vite cli
  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  return win
}

app.whenReady().then(() => {
  SessionRepository.sanitizeSessionsOnStartup()
  registerIpcHandlers()
  mainWindow = createMainWindow()
  setHostWindow(mainWindow)

  mainWindow.on('closed', () => {
    setHostWindow(null)
    mainWindow = null
    AgentOrchestrator.abortAll()
    closeAllWebChatWindows()
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow()
      setHostWindow(mainWindow)
    }
  })
})

app.on('before-quit', () => {
  AgentOrchestrator.abortAll()
  closeAllWebChatWindows()
})

app.on('window-all-closed', () => {
  AgentOrchestrator.abortAll()
  closeAllWebChatWindows()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

process.on('SIGINT', () => {
  AgentOrchestrator.abortAll()
  closeAllWebChatWindows()
  app.quit()
  process.exit(0)
})

process.on('SIGTERM', () => {
  AgentOrchestrator.abortAll()
  closeAllWebChatWindows()
  app.quit()
  process.exit(0)
})
