import fs from 'node:fs'
import { dialog, ipcMain, BrowserWindow } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc-channels'
import type { Session, WebChatTargetId, WebChatTargetInfo, WebChatDockSyncPayload, CustomToolsConfig, PromptKey, SkillScope, SkillInstallRequest, ClickRole } from '@shared/types'
import { DEFAULT_CUSTOM_TOOLS_CONFIG } from '@shared/types'
import { SessionRepository } from './services/db/repository'
import {
  listWebChatTargets,
  getWebChatStatuses,
  setWebChatStatusListener,
  openWebChat,
} from './services/web-chat/web-chat-service'
import { AgentOrchestrator } from './services/agent/orchestrator'
import { formatRunLog } from './services/agent/run-log'
import { DirectoryExplorer } from './services/tools/explorer'
import {
  getClickTargetsForTarget,
  setClickTarget as setClickTargetStore,
  clearClickTarget as clearClickTargetStore,
  armCoordinatePicker,
} from './services/web-chat/click-targets'
import { getWebChatProfile } from './services/web-chat/profiles'
import { ensureWindow, getWindow, previewChatKey, syncWebChatDock, onDockReveal } from './services/web-chat/window-manager'
import * as GitService from './services/git/git-service'
import { getFileSuggestionSettings, saveFileSuggestionSettings } from './services/agent/ai-settings'
import { listProviders } from './services/agent/ai-providers'
import {
  getBasePrompt,
  saveBasePrompt,
  resetBasePrompt,
  getAllPrompts,
  savePrompt,
  resetPrompt,
  resetAllPrompts,
} from './services/agent/base-prompt'
import { SkillsService } from './services/agent/skills-service'
import { clearSessionState } from './services/agent/workspace-state'
import { NotificationService } from './services/notification/notification-service'

export function registerIpcHandlers(): void {
  // Broadcast helper
  const broadcast = (channel: string, payload: any) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(channel, payload)
      }
    }
  }

  // Setup orchestrator callbacks
  AgentOrchestrator.setCallbacks({
    onTimelineUpdate: (item) => broadcast(IPC_CHANNELS.EVENT_TIMELINE_UPDATE, item),
    onSessionUpdate: (session) => broadcast(IPC_CHANNELS.EVENT_SESSION_UPDATE, session),
    onTerminalChunk: (data) => broadcast(IPC_CHANNELS.EVENT_TERMINAL_CHUNK, data),
  })

  // Setup notification service broadcast
  NotificationService.setBroadcast(broadcast)

  // Notify renderer when a docked web chat view asks to be revealed
  onDockReveal((targetId) => {
    broadcast(IPC_CHANNELS.EVENT_WEB_CHAT_DOCK_REVEAL, targetId)
  })

  ipcMain.handle(IPC_CHANNELS.SYNC_WEB_CHAT_DOCK, async (_e, payload: WebChatDockSyncPayload) => {
    await syncWebChatDock(payload)
  })

  // Setup status poller listener from web-chat-service
  setWebChatStatusListener((statuses) => {
    const targets = listWebChatTargets()
    for (const target of targets) {
      const status = statuses[target.id] ?? 'idle'
      broadcast(IPC_CHANNELS.EVENT_TARGET_STATUS_UPDATE, {
        ...target,
        status,
        isReady: true,
      })
    }
  })

  // 1. Sessions
  ipcMain.handle(IPC_CHANNELS.GET_SESSIONS, () => {
    return SessionRepository.getSessions()
  })

  ipcMain.handle(IPC_CHANNELS.CREATE_SESSION, (_e, targetId: WebChatTargetId, workspacePath: string, title?: string) => {
    const defaults = SessionRepository.getSessionDefaults()
    const session: Session = {
      id: `sess_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: title || `Session ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId,
      workspacePath,
      autoApprove: defaults.autoApprove,
      delays: defaults.delays,
      customTools: defaults.customTools,
      status: 'idle',
    }
    SessionRepository.saveSession(session)
    return session
  })

  ipcMain.handle(IPC_CHANNELS.SELECT_SESSION, (_e, sessionId: string) => {
    const session = SessionRepository.getSessionById(sessionId)
    if (!session) throw new Error(`Session not found: ${sessionId}`)
    const timeline = SessionRepository.getTimeline(sessionId)
    return { session, timeline }
  })

  ipcMain.handle(IPC_CHANNELS.DELETE_SESSION, (_e, sessionId: string) => {
    clearSessionState(sessionId)
    return SessionRepository.deleteSession(sessionId)
  })

  ipcMain.handle(IPC_CHANNELS.UPDATE_SESSION_SETTINGS, (_e, sessionId: string, updates: Partial<Session>) => {
    const session = SessionRepository.getSessionById(sessionId)
    if (!session) throw new Error(`Session not found: ${sessionId}`)
    const updated = { ...session, ...updates, updatedAt: Date.now() }
    SessionRepository.saveSession(updated)

    const defaultsUpdate: any = {}
    const syncUpdates: Partial<Session> = {}
    if (updates.autoApprove !== undefined) {
      defaultsUpdate.autoApprove = updates.autoApprove
      syncUpdates.autoApprove = updates.autoApprove
    }
    if (updates.delays !== undefined) {
      defaultsUpdate.delays = updates.delays
      syncUpdates.delays = updates.delays
    }
    if (Object.keys(defaultsUpdate).length > 0) {
      SessionRepository.saveSessionDefaults(defaultsUpdate)
      SessionRepository.updateAllSessions(syncUpdates)
    }

    return updated
  })

  // 2. Targets
  ipcMain.handle(IPC_CHANNELS.GET_TARGETS, (): WebChatTargetInfo[] => {
    const statuses = getWebChatStatuses()
    return listWebChatTargets().map((t) => ({
      ...t,
      status: statuses[t.id] ?? 'idle',
      isReady: true,
    }))
  })

  ipcMain.handle(IPC_CHANNELS.OPEN_TARGET_WINDOW, async (_e, targetId: WebChatTargetId) => {
    await openWebChat(targetId)
    return true
  })

  // 3. Execution
  ipcMain.handle(IPC_CHANNELS.SEND_USER_MESSAGE,
    async (_e, sessionId: string, text: string, options?: { queue?: boolean; interrupt?: boolean }) => {
      AgentOrchestrator.handleUserMessage(sessionId, text, options).catch((err) => {
        console.error('Agent execution error:', err)
      })
    },
  )

  ipcMain.handle(IPC_CHANNELS.SCRAPE_WEB_CHAT_RESPONSE, (_e, sessionId: string) =>
    AgentOrchestrator.scrapeAndContinue(sessionId),
  )

  ipcMain.handle(IPC_CHANNELS.GET_CLICK_TARGETS, (_e, targetId: WebChatTargetId) =>
    getClickTargetsForTarget(targetId),
  )

  ipcMain.handle(
    IPC_CHANNELS.SET_CLICK_TARGET,
    (_e, targetId: WebChatTargetId, role: ClickRole, x: number, y: number) =>
      setClickTargetStore(targetId, role, x, y),
  )

  ipcMain.handle(
    IPC_CHANNELS.CLEAR_CLICK_TARGET,
    (_e, targetId: WebChatTargetId, role: ClickRole) => {
      clearClickTargetStore(targetId, role)
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.PICK_CLICK_TARGET,
    async (_e, targetId: WebChatTargetId, role: ClickRole) => {
      const target = getWebChatProfile(targetId)
      // Reuse the session window if the agent is running for this target,
      // otherwise fall back to the preview window.
      let win = getWindow(previewChatKey(targetId))
      if (!win || win.isDestroyed()) {
        win = await ensureWindow(previewChatKey(targetId), target)
      }
      if (!win || win.isDestroyed()) return null
      win.show()
      win.focus()
      const picked = await armCoordinatePicker(win)
      if (!picked) return null
      return setClickTargetStore(targetId, role, picked.x, picked.y)
    },
  )

  ipcMain.handle(IPC_CHANNELS.APPROVE_TOOL_CALL, (_e, _sessionId: string, toolCallId: string) => {
    AgentOrchestrator.approveToolCall(toolCallId)
  })

  ipcMain.handle(IPC_CHANNELS.REJECT_TOOL_CALL, (_e, _sessionId: string, toolCallId: string) => {
    AgentOrchestrator.rejectToolCall(toolCallId)
  })

  ipcMain.handle(IPC_CHANNELS.RESPOND_TO_USER_INPUT, (_e, _sessionId: string, answer: string) => {
    const parts = answer.split(':::')
    if (parts.length === 2) {
      AgentOrchestrator.respondToUserInput(parts[0], parts[1])
    }
  })

  ipcMain.handle(IPC_CHANNELS.ABORT_AGENT, (_e, sessionId: string) => {
    AgentOrchestrator.abortAgent(sessionId)
  })

  ipcMain.handle(IPC_CHANNELS.RETRY_LAST_TURN, (_e, sessionId: string) =>
    AgentOrchestrator.retryLastTurn(sessionId),
  )

  ipcMain.handle(IPC_CHANNELS.ROLLBACK_TURN, (_e, sessionId: string, turnIndex: number) =>
    AgentOrchestrator.rollbackTurn(sessionId, turnIndex),
  )

  ipcMain.handle(IPC_CHANNELS.ROLLBACK_LAST_TURN, (_e, sessionId: string) =>
    AgentOrchestrator.rollbackLastTurn(sessionId),
  )

  ipcMain.handle(IPC_CHANNELS.GET_RUN_LOG, (_e, sessionId: string) => formatRunLog(sessionId))

  // 4. Workspace
  ipcMain.handle(IPC_CHANNELS.SELECT_WORKSPACE_FOLDER, async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
    })
    if (!result.canceled && result.filePaths.length > 0) {
      return result.filePaths[0]
    }
    return null
  })

  ipcMain.handle(IPC_CHANNELS.GET_WORKSPACE_TREE, (_e, dirPath?: string) => {
    const target = dirPath || process.cwd()
    return DirectoryExplorer.getDirectoryTree(target)
  })

  ipcMain.handle(IPC_CHANNELS.GET_FILE_CONTENT, (_e, filePath: string) => {
    try {
      if (fs.existsSync(filePath)) {
        return fs.readFileSync(filePath, 'utf-8')
      }
      return ''
    } catch {
      return ''
    }
  })

  ipcMain.handle(IPC_CHANNELS.GET_MODIFIED_FILES, (_e, sessionId: string) => {
    return SessionRepository.getModifiedFiles(sessionId)
  })

  // 5. Git & Source Control
  ipcMain.handle(IPC_CHANNELS.GIT_GET_STATUS, async (_e, projectRoot: string) => {
    return GitService.getStatus(projectRoot)
  })

  ipcMain.handle(IPC_CHANNELS.GIT_STAGE_FILE, async (_e, projectRoot: string, relativePath: string) => {
    return GitService.stageFile(projectRoot, relativePath)
  })

  ipcMain.handle(IPC_CHANNELS.GIT_STAGE_ALL, async (_e, projectRoot: string) => {
    return GitService.stageAllFiles(projectRoot)
  })

  ipcMain.handle(IPC_CHANNELS.GIT_UNSTAGE_FILE, async (_e, projectRoot: string, relativePath: string) => {
    return GitService.unstageFile(projectRoot, relativePath)
  })

  ipcMain.handle(IPC_CHANNELS.GIT_DISCARD_FILE, async (_e, projectRoot: string, relativePath: string) => {
    return GitService.discardFile(projectRoot, relativePath)
  })

  ipcMain.handle(IPC_CHANNELS.GIT_DISCARD_ALL, async (_e, projectRoot: string) => {
    return GitService.discardAllFiles(projectRoot)
  })

  ipcMain.handle(IPC_CHANNELS.GIT_COMMIT, async (_e, projectRoot: string, message: string) => {
    return GitService.commitChanges(projectRoot, message)
  })

  ipcMain.handle(IPC_CHANNELS.GIT_DIFF, async (_e, projectRoot: string, relativePath: string, staged: boolean) => {
    return GitService.getDiffContent(projectRoot, relativePath, staged)
  })

  ipcMain.handle(IPC_CHANNELS.GIT_INIT, async (_e, projectRoot: string) => {
    return GitService.initRepository(projectRoot)
  })

  // 6. Custom Tools Settings
  ipcMain.handle(IPC_CHANNELS.UPDATE_CUSTOM_TOOLS, async (_e, sessionId: string, config: CustomToolsConfig) => {
    const session = SessionRepository.getSessionById(sessionId)
    if (!session) throw new Error(`Session ${sessionId} not found`)
    session.customTools = config
    session.updatedAt = Date.now()
    SessionRepository.saveSession(session)

    SessionRepository.saveSessionDefaults({ customTools: config })
    SessionRepository.updateAllSessions({ customTools: config })

    broadcast(IPC_CHANNELS.EVENT_SESSION_UPDATE, session)
    return config
  })

  ipcMain.handle(IPC_CHANNELS.GET_CUSTOM_TOOLS, async (_e, sessionId: string) => {
    const session = SessionRepository.getSessionById(sessionId)
    return session?.customTools || SessionRepository.getSessionDefaults().customTools
  })

  // 7. File Suggestion & AI Settings
  ipcMain.handle(IPC_CHANNELS.GET_FILE_SUGGESTION_SETTINGS, async () => {
    return getFileSuggestionSettings()
  })

  ipcMain.handle(IPC_CHANNELS.SAVE_FILE_SUGGESTION_SETTINGS, async (_e, updates: any) => {
    return saveFileSuggestionSettings(updates)
  })

  ipcMain.handle(IPC_CHANNELS.GET_AI_PROVIDERS, async () => {
    return listProviders()
  })

  // 8. Prompt Settings
  ipcMain.handle(IPC_CHANNELS.GET_PROMPTS, async () => {
    return getAllPrompts()
  })

  ipcMain.handle(IPC_CHANNELS.SAVE_PROMPT, async (_e, key: PromptKey, prompt: string) => {
    return savePrompt(key, prompt)
  })

  ipcMain.handle(IPC_CHANNELS.RESET_PROMPT, async (_e, key: PromptKey) => {
    return resetPrompt(key)
  })

  ipcMain.handle(IPC_CHANNELS.RESET_ALL_PROMPTS, async () => {
    return resetAllPrompts()
  })

  // Legacy Base Prompt Settings
  ipcMain.handle(IPC_CHANNELS.GET_BASE_PROMPT, async () => {
    return getBasePrompt()
  })

  ipcMain.handle(IPC_CHANNELS.SAVE_BASE_PROMPT, async (_e, prompt: string) => {
    saveBasePrompt(prompt)
    return getBasePrompt()
  })

  ipcMain.handle(IPC_CHANNELS.RESET_BASE_PROMPT, async () => {
    resetBasePrompt()
    return getBasePrompt()
  })

  // 9. Skills Management
  ipcMain.handle(IPC_CHANNELS.GET_SKILLS, async (_e, workspacePath?: string) => {
    return SkillsService.listSkills(workspacePath)
  })

  ipcMain.handle(IPC_CHANNELS.GET_SKILL_CONTENT, async (_e, skillId: string, workspacePath?: string) => {
    return SkillsService.getSkillContent(skillId, workspacePath)
  })

  ipcMain.handle(IPC_CHANNELS.TOGGLE_SKILL, async (_e, skillId: string, enabled: boolean, workspacePath?: string) => {
    return SkillsService.toggleSkill(skillId, enabled, workspacePath)
  })

  ipcMain.handle(IPC_CHANNELS.TOGGLE_ALL_SKILLS, async (_e, enabled: boolean, workspacePath?: string) => {
    return SkillsService.toggleAllSkills(enabled, workspacePath)
  })

  ipcMain.handle(IPC_CHANNELS.INSTALL_SKILL, async (_e, req: SkillInstallRequest, workspacePath?: string) => {
    if (req.sourceType === 'git') {
      return SkillsService.installFromGit(req.gitUrl!, req.targetScope, workspacePath)
    }
    if (req.sourceType === 'local-folder') {
      return SkillsService.installFromLocalPath(req.localPath!, req.targetScope, workspacePath)
    }
    if (req.sourceType === 'create') {
      return SkillsService.createNewSkill(req.name!, req.description || '', req.targetScope, workspacePath)
    }
    throw new Error(`Unsupported install source type: ${(req as any).sourceType}`)
  })

  ipcMain.handle(IPC_CHANNELS.DELETE_SKILL, async (_e, skillId: string, workspacePath?: string) => {
    return SkillsService.deleteSkill(skillId, workspacePath)
  })

  ipcMain.handle(IPC_CHANNELS.OPEN_SKILLS_FOLDER, async (_e, scope: SkillScope, workspacePath?: string) => {
    return SkillsService.openSkillsFolder(scope, workspacePath)
  })

  ipcMain.handle(IPC_CHANNELS.PICK_LOCAL_SKILL_DIRECTORY, async () => {
    const win = BrowserWindow.getFocusedWindow()
    const result = await dialog.showOpenDialog(win!, {
      title: 'Select Skill Folder or SKILL.md File',
      properties: ['openDirectory', 'openFile'],
      filters: [{ name: 'Markdown or All Files', extensions: ['md', '*'] }],
    })
    if (result.canceled || !result.filePaths.length) return null
    return result.filePaths[0]
  })

  // 10. Interventions
  ipcMain.handle(IPC_CHANNELS.DISMISS_INTERVENTION, async (_e, id: string) => {
    return NotificationService.dismissIntervention(id)
  })
}

