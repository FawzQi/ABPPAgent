import path from 'node:path'
import fs from 'node:fs'
import type {
  AgentActivityPhase,
  AgentActivityStatus,
  InterventionType,
  Session,
  TimelineItem,
  ToolCall,
  ToolResult,
  WebChatSendResult,
} from '@shared/types'
import { SessionRepository } from '../db/repository'
import {
  sendToWebChat,
  cancelWebChat,
  scrapeWebChatResponse,
} from '../web-chat/web-chat-service'
import { chatKeyForSession } from '../web-chat/window-manager'
import { ToolCallParser, type ParsedAssistantResponse } from './parser'
import {
  decodeWithLocalLlm,
  decideFollowUpWithLocalLlm,
  formatNaturalToolResults,
  type LocalDecoderFn,
  type LocalFollowUpDeciderFn,
} from './local-decoder'
import {
  triageUserTask,
  runReadOnlyDependencyChecks,
  assembleEscalationPrompt,
  checkFileIntegrity,
  buildErrorFollowUpPrompt,
  type MitmTriageFn,
  type FileIntegrityResult,
} from './mitm-coordinator'
import { selectRelevantFilesWithDecision } from './file-selector'
import { getFileSuggestionSettings } from './ai-settings'
import { PermissionGateway } from './permissions'
import {
  buildSystemPrompt,
  appendToolJsonFormatRule,
  buildToolFormatWarningPrompt,
  formatUserPromptContext,
} from './prompt'
import { ProcessRunner } from '../tools/runner'
import { FilesystemTools } from '../tools/filesystem'
import { DirectoryExplorer } from '../tools/explorer'
import { CustomToolsService, getExtendedEnv } from '../tools/custom-tools'
import { GitTools } from '../tools/git-tools'
import { ProcessManager } from '../tools/process-manager'
import { getBasePrompt, getAllPrompts } from './base-prompt'
import { SkillsService } from './skills-service'
import {
  validateCall,
  checkReread,
  fileInfo,
  forget,
  typecheck,
  recordRead,
  hasReadCurrentVersion,
} from './workspace-state'
import { createCheckpoint, restoreCheckpoint, runGit } from '../git/git-service'
import { KeyedLock } from './session-lock'
import { isMutatingTool, isReadOnlyCommand } from './tool-policy'
import { redactSecrets } from './sensitive'
import { stripAnsi, truncateHeadTail } from '../tools/text'
import {
  inspectVerificationEvidence as inspectVerification,
  isVerificationCommand,
} from './verification'
import { buildWorkspaceTree } from './repo-instructions'
import { buildSelfReview } from './self-review'
import {
  initRunState,
  loadRunState,
  saveRunState,
  updateRunState,
  recordFilesRead,
  recordFilesModified,
  recordCommand,
  recordOpenError,
} from './run-state'
import { buildRunStateBlock, buildResumeBlock } from './context-builder'
import { appendRunLog, hashPrompt } from './run-log'
import {
  MAX_AGENT_RUN_MS,
  MAX_AGENT_TOOL_CALLS,
  MAX_AGENT_TURNS,
  MAX_TOOL_RESULT_CHARS,
  MAX_TURN_RESULTS_CHARS,
} from './budget'
import {
  pickFallbackTarget,
  recordProviderFailure,
  recordProviderSuccess,
} from './provider-health'

export type ModelTurn = (prompt: string, signal?: AbortSignal) => Promise<{
  ok: boolean
  text?: string
  error?: string
  wasStopped?: boolean
  continueClickCount?: number
  diagnostic?: 'partial' | 'empty' | 'transport'
  needsIntervention?: boolean
  interventionType?: InterventionType
}>

export interface OrchestratorCallbacks {
  onTimelineUpdate: (item: TimelineItem) => void
  onSessionUpdate: (session: Session) => void
  onTerminalChunk: (data: { toolCallId: string; chunk: string }) => void
  onAgentStatusChange?: (activity: AgentActivityStatus) => void
}

export {
  MAX_AGENT_TURNS,
  MAX_AGENT_TOOL_CALLS,
  MAX_TOOL_RESULT_CHARS,
  MAX_TURN_RESULTS_CHARS,
  MAX_AGENT_RUN_MS,
} from './budget'

export function waitForUser<T>(
  register: (resolve: (value: T) => void) => void,
  signal: AbortSignal,
  abortedValue: T,
): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false
    const settle = (value: T) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const onAbort = () => settle(abortedValue)
    signal.addEventListener('abort', onAbort, { once: true })
    register(settle)
    if (signal.aborted) onAbort()
  })
}

const JSON_FORMAT_EXAMPLE = `{
  "thought": "why I am doing this",
  "tool_call_name": "read_file",
  "parameter": { "AbsolutePath": "src/App.tsx" }
}`

/** Recovery prompt: restates the strict JSON turn format. Sent only when a turn is unusable. */
function formatErrorPrompt(problem?: string): string {
  return `# Tool Call Format Error\n${problem ?? 'Your previous message could not be parsed as a tool call.'}\n\nReply with a JSON object (or JSON array for batched tool calls):\n\`\`\`json\n${JSON_FORMAT_EXAMPLE}\n\`\`\`\nTo end the task: \`{"thought": "...", "tool_call_name": "finish", "parameter": {"summary": "..."}}\``
}

export function computeCooldownDuration(
  baseCooldownMs: number = 3000,
  minRandomMs: number = 0,
  maxRandomMs: number = 0
): number {
  const min = Math.max(0, minRandomMs)
  const max = Math.max(min, maxRandomMs)
  const randomDelay = max > min ? Math.floor(Math.random() * (max - min + 1)) + min : min
  return baseCooldownMs + randomDelay
}

export class AgentDoubtDetector {
  private static DOUBT_PATTERNS = [
    /tools?\s+(?:are|is)\s+no\s+longer\s+available/i,
    /only\s+have\s+(?:web|search)\s+tools/i,
    /current\s+toolset\s+only\s+exposes/i,
    /no\s+longer\s+available\s+to\s+me/i,
    /cannot\s+read\s+(?:back\s+)?(?:the\s+)?file/i,
    /cannot\s+verify\s+or\s+write/i,
    /don't\s+have\s+file\s+tools/i,
    /lacks?\s+file\s+tools/i,
    /could\s+you\s+(?:run|paste|execute)\s*[:\s]+(?:wc|head|git|cat|bash|ls|npm)/i,
    /please\s+(?:run|paste|execute)\s*[:\s]+(?:wc|head|git|cat|bash|ls|npm)/i,
    /run\s+(?:wc\s+-|head\s+-|git\s+checkout|git\s+status|git\s+diff)/i,
    /restore\s+the\s+affected\s+files\s+from\s+git/i,
  ]

  static hasDoubtOrHelplessness(text: string): boolean {
    return this.DOUBT_PATTERNS.some((p) => p.test(text))
  }
}

export class AgentIntentDetector {
  private static COMPLETION_PATTERNS = [
    /\b(task is completed|all changes have been made|successfully (?:updated|implemented|fixed|created|resolved)|i have finished|everything is set up|the task is done|here is the summary|summary of changes)\b/i,
  ]

  static isClearCompletion(text: string): boolean {
    return this.COMPLETION_PATTERNS.some((p) => p.test(text))
  }

  private static INTENT_PATTERNS = [
    /\b(?:(?:now\s+)?let\s+me|i\s+will|i'll|i\s+need\s+to|let's|going\s+to|starting\s+to)\s+(?:read|explore|search|check|look|inspect|open|run|find|examine|update|modify|edit|write|implement|start)\b/i,
    /\b(?:first|next|now),?\s+(?:i\s+will|let's|let\s+me)\b/i,
    /\b(?:i\s+am|i'm|i\s+will)\s+(?:working|looking|checking|exploring|inspecting|preparing)\b/i,
  ]

  /**
   * Detects whether an assistant message without tool calls is vague or an unfulfilled
   * statement of intent to use tools or explore the codebase (rather than a finished result).
   */
  static isVagueOrUnfulfilled(text: string): boolean {
    const trimmed = text.trim()
    if (!trimmed) return true

    // If it clearly announces completion, it is NOT an unfulfilled action
    if (this.COMPLETION_PATTERNS.some((p) => p.test(trimmed))) {
      return false
    }

    // 1. Ends with a colon (e.g. "Now let me read the PersonModal component to understand the card info layout:")
    if (/:$/.test(trimmed)) {
      return true
    }

    // 2. Action verbs indicating immediate exploration/tool invocation
    if (this.INTENT_PATTERNS.some((p) => p.test(trimmed))) {
      return true
    }

    // 3. Short conversational response without substance or tool invocation
    if (
      trimmed.length < 250 &&
      /\b(?:okay|sure|understood|working on|on it|take a look|let me|i will|i'll|starting|explore|select the tools)\b/i.test(
        trimmed,
      )
    ) {
      return true
    }

    return false
  }

  // Alias for backward-compatibility
  static isUnfulfilledAction(text: string): boolean {
    return this.isVagueOrUnfulfilled(text)
  }
}

export class AgentOrchestrator {
  private static runner = new ProcessRunner()
  private static activeSessions = new Map<string, { abortController: AbortController }>()
  private static sessionLock = new KeyedLock()
  private static pendingApprovals = new Map<string, { sessionId: string; resolve: (approved: boolean) => void }>()
  private static pendingUserInputs = new Map<string, { sessionId: string; resolve: (answer: string) => void }>()
  /** Follow-up messages sent while a run is active, drained in FIFO order. */
  private static pendingMessages = new Map<string, string[]>()
  private static callbacks?: OrchestratorCallbacks

  static setCallbacks(callbacks: OrchestratorCallbacks): void {
    this.callbacks = callbacks
  }

  private static emitActivity(
    session: Session,
    phase: AgentActivityPhase,
    label: string,
    detail?: string,
  ): void {
    this.callbacks?.onAgentStatusChange?.({
      sessionId: session.id,
      status: session.status,
      phase,
      label,
      detail,
      updatedAt: Date.now(),
    })
  }

  /**
   * Start a new agent run with a user prompt.
   */
  static async handleUserMessage(
    sessionId: string,
    userText: string,
    options: { queue?: boolean; interrupt?: boolean } = {},
  ): Promise<void> {
    const session = SessionRepository.getSessionById(sessionId)
    if (!session) throw new Error(`Session ${sessionId} not found`)

    const releaseLock = this.sessionLock.tryAcquire(sessionId)
    if (!releaseLock) {
      // Steering: queue the message (the default) instead of dropping it.
      if (options.queue !== false) {
        const queue = this.pendingMessages.get(sessionId) ?? []
        queue.push(userText)
        this.pendingMessages.set(sessionId, queue)
        if (options.interrupt) this.abortAgent(sessionId)

        const queuedItem: TimelineItem = {
          id: `msg_${Date.now()}_queued`,
          sessionId,
          role: 'assistant',
          content: options.interrupt
            ? 'Interrupting the current run. Your instruction is queued and will start next.'
            : 'Queued: this message will run after the current run finishes.',
          timestamp: Date.now(),
        }
        SessionRepository.saveTimelineItem(queuedItem)
        this.callbacks?.onTimelineUpdate(queuedItem)
        return
      }

      const busyItem: TimelineItem = {
        id: `msg_${Date.now()}_busy`,
        sessionId,
        role: 'assistant',
        content: 'A run is already active for this session. Wait for it to stop or pause before sending another message.',
        timestamp: Date.now(),
      }
      SessionRepository.saveTimelineItem(busyItem)
      this.callbacks?.onTimelineUpdate(busyItem)
      return
    }

    try {

    // Save user message to timeline
    const userItem: TimelineItem = {
      id: `msg_${Date.now()}_u`,
      sessionId,
      role: 'user',
      content: userText,
      timestamp: Date.now(),
    }
    SessionRepository.saveTimelineItem(userItem)
    this.callbacks?.onTimelineUpdate(userItem)

    // Update session status
    session.status = 'running'
    session.updatedAt = Date.now()
    SessionRepository.saveSession(session)
    this.callbacks?.onSessionUpdate(session)

    const abortController = new AbortController()
    this.activeSessions.set(sessionId, { abortController })

    // Check if this is turn 1 (first user prompt in session)
    const existingTimeline = SessionRepository.getTimeline(sessionId)
    const isFirstTurn = existingTimeline.filter((t) => t.role === 'user').length <= 1

    let effectiveUserText = userText
    const isPlanMode = /^\/plan\b/i.test(userText.trim())
    if (isPlanMode) {
      const planGoal = userText.trim().replace(/^\/plan\s*/i, '')
      effectiveUserText = `[Plan Mode Active - Read-Only Research & Design]\nYou are in Plan Mode. Investigate the codebase using read_file, grep_search, and list_directory, and run only read-only shell commands (git status/diff/log, ls, cat, grep, rg, wc, head, tail). DO NOT modify files, install dependencies, commit, or redirect output. Once you understand the required changes, outline a step-by-step implementation plan with file paths and expected diffs, and invoke the 'finish' tool with your plan summary.\n\nUser Goal: ${planGoal || 'Analyze codebase and plan implementation'}`
    }

    // Check for slash command matching an enabled skill (Claude Code compatible)
    if (!isPlanMode && session.customTools?.enableSkills !== false) {
      const slashMatch = SkillsService.matchSlashCommand(userText, session.workspacePath)
      // Skill slash commands stay opt-in via the skills toggle. Plugin
      // UserPromptSubmit hooks are NOT appended to the prompt: they emit
      // third-party harness/plugin rules that hijack the model when the agent
      // is driven through a web chat.
      if (slashMatch) {
        try {
          const skillContent = SkillsService.getSkillContent(slashMatch.skill.id, session.workspacePath)
          const promptRemainder = slashMatch.promptWithoutCommand
            ? slashMatch.promptWithoutCommand
            : `Follow the guidelines and instructions for skill: ${slashMatch.skill.name}`
          effectiveUserText = `[Active Skill Directives: ${slashMatch.skill.name}]\n${skillContent}\n\n---\n${promptRemainder}`
        } catch {
          // ignore error and proceed with userText
        }
      }
    }

    let promptToSend = effectiveUserText

    // Provide ONLY workspace path and project folder tree — no role or format rules.
    const projectTree = `Project Tree:\n\`\`\`\n${buildWorkspaceTree(session.workspacePath)}\n\`\`\``
    const prompts = getAllPrompts()

    if (isFirstTurn) {
      const baseContext = buildSystemPrompt(
        session.workspacePath,
        projectTree || undefined,
        session.customTools,
        prompts.basePrompt.current,
      )
      promptToSend = `${baseContext}\n\n${effectiveUserText}`
    } else {
      const promptParts = [formatUserPromptContext(session.workspacePath, session.customTools), projectTree, effectiveUserText]
      promptToSend = promptParts.join('\n\n')
    }

    try {
      // Preserve durable progress from an earlier paused run before resetting
      // the task for this message.
      const previousRun = loadRunState(session.id)
      const resumable =
        previousRun.status !== 'done' &&
        previousRun.status !== 'idle' &&
        Boolean(
          previousRun.task ||
            previousRun.todo.length ||
            previousRun.filesModified.length ||
            previousRun.nextStep,
        )
      if (resumable) {
        promptToSend = `${buildResumeBlock(previousRun)}\n\n${promptToSend}`
      }
      initRunState(session.id, effectiveUserText)
      await this.runLoop(session, promptToSend, abortController.signal, isPlanMode)
    } catch (err: any) {
      if (abortController.signal.aborted) {
        session.status = 'paused'
      } else {
        session.status = 'error'
        appendRunLog({
          ts: new Date().toISOString(),
          sessionId,
          turn: 0,
          event: 'error',
          errorClass: err?.name || 'Error',
        })
        const errorItem: TimelineItem = {
          id: `msg_${Date.now()}_err`,
          sessionId,
          role: 'assistant',
          content: `⚠️ Error during execution: ${err.message}`,
          timestamp: Date.now(),
        }
        SessionRepository.saveTimelineItem(errorItem)
        this.callbacks?.onTimelineUpdate(errorItem)
      }
      SessionRepository.saveSession(session)
      this.callbacks?.onSessionUpdate(session)
    } finally {
      this.activeSessions.delete(sessionId)
      if (abortController.signal.aborted) {
        // runLoop exits via `break` on abort, so status must be reset here or the UI stays 'running'
        session.status = 'idle'
        session.updatedAt = Date.now()
        appendRunLog({ ts: new Date().toISOString(), sessionId, turn: 0, event: 'abort' })
        updateRunState(sessionId, (state) => {
          if (state.status === 'running') state.status = 'paused'
        })
        const stopItem: TimelineItem = {
          id: `msg_${Date.now()}_stopped`,
          sessionId,
          role: 'assistant',
          content: '⏹ Stopped by user.',
          timestamp: Date.now(),
        }
        SessionRepository.saveTimelineItem(stopItem)
        this.callbacks?.onTimelineUpdate(stopItem)
        SessionRepository.saveSession(session)
        this.callbacks?.onSessionUpdate(session)
      }
    }
    } finally {
      updateRunState(sessionId, (state) => {
        if (state.status !== 'running') return
        if (session.status === 'paused' || session.status === 'error') {
          state.status = 'paused'
        } else if (session.status === 'idle') {
          state.status = 'done'
        }
      })
      this.emitActivity(session, 'idle', '')
      releaseLock()
      this.drainQueue(sessionId)
    }
  }

  /** Start the next queued follow-up message, if any, after the lock is free. */
  private static drainQueue(sessionId: string): void {
    const queue = this.pendingMessages.get(sessionId)
    if (!queue?.length) return
    const next = queue.shift()!
    if (!queue.length) this.pendingMessages.delete(sessionId)
    void this.handleUserMessage(sessionId, next)
  }

  /** Number of follow-up messages waiting behind the active run. */
  static getQueuedMessageCount(sessionId: string): number {
    return this.pendingMessages.get(sessionId)?.length ?? 0
  }

  /** Re-send the most recent user message in this session. */
  static async retryLastTurn(sessionId: string): Promise<boolean> {
    const lastUser = [...SessionRepository.getTimeline(sessionId)]
      .reverse()
      .find((item) => item.role === 'user' && item.content?.trim())
    if (!lastUser?.content) return false
    await this.handleUserMessage(sessionId, lastUser.content)
    return true
  }

  /**
   * Autonomous multi-turn loop inside the same web-chat session using sendToWebChat.
   */
  static async runLoop(
    session: Session,
    prompt: string,
    signal: AbortSignal,
    isPlanMode: boolean = false,
    modelTurn?: ModelTurn,
    localDecoder?: LocalDecoderFn,
    initialResponse?: WebChatSendResult,
    localFollowUpDecider?: LocalFollowUpDeciderFn,
    mitmTriage?: MitmTriageFn,
  ): Promise<void> {
    let currentPrompt: string | null = prompt
    let pendingInitialResponse: WebChatSendResult | undefined = initialResponse
    let recoveryAttempts = 0
    const recentCalls: { name: string; argsHash: string; output: string; isError?: boolean }[] = []

    const cooldownTimerMs = session.delays?.cooldownTimerMs ?? session.delays?.sendPromptDelayMs ?? 3000
    const toolExecutionDelayMs = session.delays?.toolExecutionDelayMs ?? 150

    let cooldownExpiresAt = 0
    let turns = 0
    let toolCallCount = 0
    const runStartedAt = Date.now()
    // Providers already tried in this run; prevents fallback ping-pong.
    const attemptedTargets = new Set<Session['targetId']>()

    // Stage 1 & 2 (MITM Triage & Context Assembly): before sending to Web Chat,
    // check whether this is a lightweight local task or needs curated context.
    const aiSettings = await getFileSuggestionSettings().catch(() => null)
    const fileSelectorEnabled = aiSettings?.enabled ?? true
    const alwaysAskWebChat = !mitmTriage && (aiSettings?.alwaysAskWebChat ?? false)

    const activeTriage: MitmTriageFn | undefined =
      mitmTriage ?? (modelTurn || process.env.VITEST || alwaysAskWebChat ? undefined : triageUserTask)

    if (alwaysAskWebChat && !pendingInitialResponse && currentPrompt && !signal.aborted) {
      if (fileSelectorEnabled && !modelTurn && !process.env.VITEST) {
        const userTaskText = loadRunState(session.id).task || currentPrompt
        const workspaceTree = buildWorkspaceTree(session.workspacePath)
        this.emitActivity(session, 'selecting_files', 'Selecting relevant files...')
        const decSelection = await selectRelevantFilesWithDecision({
          userTask: userTaskText,
          workspaceRoot: session.workspacePath,
          maxFiles: 5,
          signal,
        }).catch(() => ({ ok: false, files: [] as string[], durationMs: 0 }))
        if (signal.aborted) return
        if (decSelection.ok && decSelection.files.length > 0) {
          for (const relPath of decSelection.files) {
            const abs = path.isAbsolute(relPath) ? relPath : path.resolve(session.workspacePath, relPath)
            try {
              if (fs.existsSync(abs) && fs.statSync(abs).isFile() && fs.statSync(abs).size <= 6_000) {
                recordRead(session.id, abs)
              }
            } catch {}
          }
          this.emitActivity(session, 'building_prompt', 'Building prompt...')
          currentPrompt = assembleEscalationPrompt({
            userTask: userTaskText,
            workspaceRoot: session.workspacePath,
            workspaceTree,
            filePaths: decSelection.files,
          })
        }
      }
    }

    if (activeTriage && !pendingInitialResponse && currentPrompt && !signal.aborted) {
      const userTaskText = loadRunState(session.id).task || currentPrompt
      const workspaceTree = buildWorkspaceTree(session.workspacePath)
      this.emitActivity(session, 'triaging', 'Triaging task...')
      const triage = await activeTriage({
        userTask: userTaskText,
        workspaceRoot: session.workspacePath,
        workspaceTree,
        customTools: session.customTools,
        signal,
      })
      if (signal.aborted) return

      const finishWithSummary = (summaryText: string): void => {
        const finishToolCallId = `finish_${Date.now()}`
        const finishToolItem: TimelineItem = {
          id: `msg_${Date.now()}_finish_tool`,
          sessionId: session.id,
          role: 'tool',
          toolCall: {
            id: finishToolCallId,
            name: 'finish',
            args: { summary: summaryText },
            status: 'auto_approved',
            result: {
              toolCallId: finishToolCallId,
              name: 'finish',
              output: summaryText,
              isError: false,
            },
          },
          timestamp: Date.now(),
        }
        SessionRepository.saveTimelineItem(finishToolItem)
        this.callbacks?.onTimelineUpdate(finishToolItem)
        session.status = 'idle'
        session.updatedAt = Date.now()
        updateRunState(session.id, (state) => {
          state.status = 'done'
          state.nextStep = ''
        })
        SessionRepository.saveSession(session)
        this.callbacks?.onSessionUpdate(session)
      }

      if (triage.route === 'refuse') {
        finishWithSummary(triage.refusalMessage || triage.reason || 'Task cannot be executed with available tools.')
        return
      }

      if (triage.route === 'local_direct' && triage.directCalls.length === 0 && triage.directAnswer?.trim()) {
        finishWithSummary(triage.directAnswer.trim())
        return
      }

      if (triage.route === 'local_direct' && triage.directCalls.length > 0) {
        const directResults: ToolResult[] = []
        for (const call of triage.directCalls) {
          if (signal.aborted) break
          const validationError = validateCall(call, session.workspacePath)
          if (validationError) {
            directResults.push({
              toolCallId: call.id,
              name: call.name,
              output: `Validation failed: ${validationError}`,
              isError: true,
            })
            continue
          }
          toolCallCount++
          const res = await this.processToolCall(session, call, signal)
          directResults.push(res)
        }
        if (signal.aborted) return

        const allOk = directResults.length > 0 && directResults.every((r) => !r.isError)
        const integrityIssues: FileIntegrityResult[] = []
        if (allOk) {
          const checkedTargets = new Set<string>()
          for (const call of triage.directCalls) {
            if (call.name === 'write_file' || call.name === 'replace_file_content' || call.name === 'apply_patch') {
              const rawTarget = typeof call.arguments?.TargetFile === 'string' ? call.arguments.TargetFile : ''
              if (rawTarget) {
                const absTarget = path.isAbsolute(rawTarget) ? rawTarget : path.join(session.workspacePath, rawTarget)
                if (checkedTargets.has(absTarget)) continue
                checkedTargets.add(absTarget)
                const check = checkFileIntegrity(absTarget)
                if (!check.ok) integrityIssues.push(check)
              }
            }
          }
        }

        if (allOk && integrityIssues.length === 0) {
          finishWithSummary(formatNaturalToolResults(directResults, triage.directCalls))
          return
        }

        // Local direct execution had an error or integrity issue -> escalate to Web Chat with error details
        currentPrompt = `${assembleEscalationPrompt({
          userTask: userTaskText,
          workspaceRoot: session.workspacePath,
          workspaceTree,
          filePaths: triage.neededFiles,
        })}\n\n${buildErrorFollowUpPrompt({
          workspaceRoot: session.workspacePath,
          integrityIssues,
          failedResults: directResults.filter((r) => r.isError),
        })}`
      } else {
        // Stage 2: Enrich escalation context with BM25 + gemini-decision-1 file selection
        // merged with triage.neededFiles (falls back seamlessly to triage.neededFiles if unavailable).
        let mergedFiles = [...triage.neededFiles]
        if (fileSelectorEnabled && !modelTurn && !process.env.VITEST && !signal.aborted) {
          this.emitActivity(session, 'selecting_files', 'Selecting relevant files...')
          const decSelection = await selectRelevantFilesWithDecision({
            userTask: userTaskText,
            workspaceRoot: session.workspacePath,
            maxFiles: 5,
            signal,
          }).catch(() => ({ ok: false, files: [] as string[], durationMs: 0 }))
          if (decSelection.ok && decSelection.files.length > 0) {
            const seen = new Set<string>()
            const combined: string[] = []
            for (const p of [...decSelection.files, ...triage.neededFiles]) {
              if (!seen.has(p)) {
                seen.add(p)
                combined.push(p)
              }
              if (combined.length >= 5) break
            }
            mergedFiles = combined
          }
        }
        if (mergedFiles.length > 0 || triage.dependencyChecks.length > 0) {
          const depOutputs =
            triage.dependencyChecks.length > 0
              ? runReadOnlyDependencyChecks(triage.dependencyChecks, session.workspacePath)
              : []
          // Register full (non-truncated) Relevant Files as read so replace_file_content works without an extra turn
          for (const relPath of mergedFiles) {
            const abs = path.isAbsolute(relPath) ? relPath : path.resolve(session.workspacePath, relPath)
            try {
              if (fs.existsSync(abs) && fs.statSync(abs).isFile() && fs.statSync(abs).size <= 6_000) {
                recordRead(session.id, abs)
              }
            } catch {}
          }
          this.emitActivity(session, 'building_prompt', 'Building prompt...')
          currentPrompt = assembleEscalationPrompt({
            userTask: userTaskText,
            workspaceRoot: session.workspacePath,
            workspaceTree,
            filePaths: mergedFiles,
            dependencyOutputs: depOutputs,
          })
        }
      }
    }

    while ((currentPrompt || pendingInitialResponse) && !signal.aborted) {
      if (Date.now() - runStartedAt >= MAX_AGENT_RUN_MS) {
        session.status = 'paused'
        session.updatedAt = Date.now()
        const timeoutItem: TimelineItem = {
          id: `msg_${Date.now()}_run_timeout`,
          sessionId: session.id,
          role: 'assistant',
          content: 'Agent paused after reaching the 30-minute run limit. Review the timeline and send a follow-up to continue.',
          timestamp: Date.now(),
        }
        SessionRepository.saveTimelineItem(timeoutItem)
        this.callbacks?.onTimelineUpdate(timeoutItem)
        SessionRepository.saveSession(session)
        this.callbacks?.onSessionUpdate(session)
        break
      }
      updateRunState(session.id, (state) => {
        state.turn = turns + 1
        state.status = 'running'
      })

      if (turns >= MAX_AGENT_TURNS || toolCallCount >= MAX_AGENT_TOOL_CALLS) {
        session.status = 'paused'
        session.updatedAt = Date.now()
        const limitItem: TimelineItem = {
          id: `msg_${Date.now()}_limit`,
          sessionId: session.id,
          role: 'assistant',
          content: `Agent paused after reaching its run limit (${turns} turns, ${toolCallCount} tool calls). Review the run, then send a follow-up to continue.`,
          timestamp: Date.now(),
        }
        SessionRepository.saveTimelineItem(limitItem)
        this.callbacks?.onTimelineUpdate(limitItem)
        SessionRepository.saveSession(session)
        this.callbacks?.onSessionUpdate(session)
        break
      }
      turns++
      const turnStartedAt = Date.now()
      // Pacing: Cooldown timer check. Agent cannot send prompt if timer is still running.
      const now = Date.now()
      if (now < cooldownExpiresAt) {
        const remaining = cooldownExpiresAt - now
        await new Promise((resolve) => setTimeout(resolve, remaining))
      }
      if (signal.aborted) break

      // 1. Either consume a pre-scraped initialResponse (Scrape & Continue) or deliver prompt to web chat
      const prompts = getAllPrompts()
      const useFreeFormFlow = Boolean(localDecoder ?? (modelTurn || process.env.VITEST ? undefined : decodeWithLocalLlm))
      let promptToDeliver = ''
      let sendResult: Awaited<ReturnType<ModelTurn>>
      if (pendingInitialResponse) {
        sendResult = pendingInitialResponse
        pendingInitialResponse = undefined
      } else {
        this.emitActivity(session, 'building_prompt', 'Building prompt...')
        const turnContext = turns > 1 && !useFreeFormFlow
          ? `${buildRunStateBlock(loadRunState(session.id))}\n\n${currentPrompt}`
          : (currentPrompt ?? '')
        promptToDeliver = appendToolJsonFormatRule(turnContext, prompts.perTurnSuffix.current)
        this.emitActivity(
          session,
          'waiting_webchat',
          'Waiting for Web Chat response...',
          session.targetId.toUpperCase(),
        )
        sendResult = await (modelTurn ?? ((turnPrompt, turnSignal) =>
          sendToWebChat(
            session.targetId,
            turnPrompt,
            session.delays?.sendDelayMs ?? session.delays?.interactionDelayMs ?? 1000,
            session.delays?.sendRandomDelayMinMs ?? 50,
            session.delays?.sendRandomDelayMaxMs ?? 150,
            turnSignal,
            chatKeyForSession(session.id),
          )))(promptToDeliver, signal)
      }
      if (signal.aborted) break

      // A human is required (signed-out provider, captcha, manual continue).
      // Pause immediately instead of retrying/falling back, which cannot fix it.
      if (!sendResult.ok && sendResult.needsIntervention) {
        session.status = 'paused'
        session.updatedAt = Date.now()
        updateRunState(session.id, (state) => {
          state.status = 'paused'
        })
        const interventionItem: TimelineItem = {
          id: `msg_${Date.now()}_intervention`,
          sessionId: session.id,
          role: 'assistant',
          content: `⚠️ **Action Paused**: ${sendResult.error ?? 'Human intervention is required.'}\n\nResolve the issue (for example, sign in to the provider in the opened window), then send a follow-up message to continue.`,
          timestamp: Date.now(),
        }
        SessionRepository.saveTimelineItem(interventionItem)
        this.callbacks?.onTimelineUpdate(interventionItem)
        appendRunLog({
          ts: new Date().toISOString(),
          sessionId: session.id,
          turn: turns,
          event: 'error',
          errorClass: `intervention_${sendResult.interventionType ?? 'unknown'}`,
        })
        SessionRepository.saveSession(session)
        this.callbacks?.onSessionUpdate(session)
        return
      }

      if (sendResult.diagnostic && !sendResult.ok) {
        cooldownExpiresAt = Date.now() + computeCooldownDuration(
          cooldownTimerMs,
          session.delays?.cooldownRandomDelayMinMs,
          session.delays?.cooldownRandomDelayMaxMs,
        )
        recordProviderFailure(session.targetId, sendResult.error)

        // Provider fallback: switch to a healthy configured target and resume
        // from durable RunState instead of restarting the conversation.
        const fallback = pickFallbackTarget(
          session.targetId,
          session.fallbackTargets,
          attemptedTargets,
        )
        if (fallback) {
          attemptedTargets.add(session.targetId)
          const previousTarget = session.targetId
          session.targetId = fallback
          session.updatedAt = Date.now()
          SessionRepository.saveSession(session)
          this.callbacks?.onSessionUpdate(session)
          const resume = loadRunState(session.id)
          if (resume.task) currentPrompt = buildResumeBlock(resume)
          const switchItem: TimelineItem = {
            id: `msg_${Date.now()}_fallback`,
            sessionId: session.id,
            role: 'assistant',
            content: `Provider "${previousTarget}" reported ${sendResult.diagnostic}; switched to "${fallback}" and resumed from durable run state.`,
            timestamp: Date.now(),
          }
          SessionRepository.saveTimelineItem(switchItem)
          this.callbacks?.onTimelineUpdate(switchItem)
          appendRunLog({
            ts: new Date().toISOString(),
            sessionId: session.id,
            turn: turns,
            event: 'error',
            errorClass: 'provider_fallback',
          })
          recoveryAttempts = 0
          continue
        }

        recoveryAttempts++
        if (recoveryAttempts <= 3) {
          currentPrompt = `The previous provider response was ${sendResult.diagnostic} and was not executed. Recover the current task using the next complete response. ${sendResult.error ?? ''}`
          continue
        }
        session.status = 'paused'
        session.updatedAt = Date.now()
        const providerItem: TimelineItem = {
          id: `msg_${Date.now()}_provider_${sendResult.diagnostic}`,
          sessionId: session.id,
          role: 'assistant',
          content: sendResult.error ?? `Provider response was ${sendResult.diagnostic}; execution paused.`,
          timestamp: Date.now(),
        }
        SessionRepository.saveTimelineItem(providerItem)
        this.callbacks?.onTimelineUpdate(providerItem)
        SessionRepository.saveSession(session)
        this.callbacks?.onSessionUpdate(session)
        break
      }

      // Mark the cooldown timer start IMMEDIATELY upon receiving response from LLM chat
      const cooldownDuration = computeCooldownDuration(
        cooldownTimerMs,
        session.delays?.cooldownRandomDelayMinMs,
        session.delays?.cooldownRandomDelayMaxMs
      )
      cooldownExpiresAt = Date.now() + cooldownDuration

      if (!sendResult.ok || !sendResult.text) {
        const errMsg = sendResult.error || 'Received empty response from web chat platform.'
        const isIntervention = /intervention|server is (?:temporarily unavailable|busy|too busy|overloaded)|服务器繁忙|服务繁忙|generation paused/i.test(errMsg)
        if (isIntervention) {
          session.status = 'paused'
          session.updatedAt = Date.now()
          const intervItem: TimelineItem = {
            id: `msg_${Date.now()}_interv`,
            sessionId: session.id,
            role: 'assistant',
            content: `⚠️ **Action Paused**: ${errMsg}\n\nPlease check the web chat tab, resolve any prompt or server issue (or click Continue), and message the agent to proceed.`,
            timestamp: Date.now(),
          }
          SessionRepository.saveTimelineItem(intervItem)
          this.callbacks?.onTimelineUpdate(intervItem)
          SessionRepository.saveSession(session)
          this.callbacks?.onSessionUpdate(session)
          return
        }
        throw new Error(errMsg)
      }

      if (sendResult.ok) recordProviderSuccess(session.targetId)

      // 2. Decode response into canonical tool calls via local LLM (lfm3),
      // falling back to deterministic parser when Ollama is unavailable or in mocked unit tests.
      this.emitActivity(session, 'decoding_response', 'Decoding actions...')
      const activeDecoder: LocalDecoderFn | undefined =
        localDecoder ?? (modelTurn || process.env.VITEST ? undefined : decodeWithLocalLlm)
      let parsed: ParsedAssistantResponse
      let usedLocalDecoder = false
      if (activeDecoder) {
        const decoded = await activeDecoder(sendResult.text, {
          userTask: loadRunState(session.id).task || prompt,
          customTools: session.customTools,
          workspaceRoot: session.workspacePath,
          signal,
        })
        if (decoded.ok && decoded.parsed) {
          parsed = decoded.parsed
          usedLocalDecoder = true
        } else {
          parsed = ToolCallParser.parse(sendResult.text)
        }
      } else {
        parsed = ToolCallParser.parse(sendResult.text)
      }
      appendRunLog({
        ts: new Date().toISOString(),
        sessionId: session.id,
        turn: turns,
        event: 'response',
        promptChars: promptToDeliver.length,
        promptHash: hashPrompt(promptToDeliver),
        rawChars: sendResult.text.length,
        toolCalls: parsed.toolCalls.map((call) => call.name),
        truncated: parsed.truncated,
        finished: parsed.finished,
        durationMs: Date.now() - turnStartedAt,
      })

      // Fail closed: never apply a mutating edit salvaged from a truncated reply.
      if (parsed.truncated && parsed.toolCalls.some((call) => isMutatingTool(call.name))) {
        const names = parsed.toolCalls
          .filter((call) => isMutatingTool(call.name))
          .map((call) => call.name)
          .join(', ')
        const truncItem: TimelineItem = {
          id: `msg_${Date.now()}_truncated_mutation`,
          sessionId: session.id,
          role: 'assistant',
          content: `Refused to execute mutating tool call(s) from a truncated response (${names}). Re-send the complete call.`,
          timestamp: Date.now(),
        }
        SessionRepository.saveTimelineItem(truncItem)
        this.callbacks?.onTimelineUpdate(truncItem)
        if (recoveryAttempts < 3) {
          recoveryAttempts++
          currentPrompt = buildToolFormatWarningPrompt(
            session.customTools,
            `Your previous response was cut off in the middle of a mutating tool call (${names}). Re-send the full, balanced JSON with the complete file content or replacement block. Do not abbreviate.`,
            getAllPrompts().recoveryPrompt.current,
          )
          continue
        }
        session.status = 'paused'
        session.updatedAt = Date.now()
        SessionRepository.saveSession(session)
        this.callbacks?.onSessionUpdate(session)
        break
      }

      if (parsed.invalidToolCalls?.length) {
        const invalidNames = parsed.invalidToolCalls.map((call) => call.name).join(', ')
        const validNames = parsed.toolCalls.map((call) => call.name).join(', ')
        const invalidItem: TimelineItem = {
          id: `msg_${Date.now()}_invalid_calls`,
          sessionId: session.id,
          role: 'assistant',
          content: `Tool call validation failed for ${parsed.invalidToolCalls.length} call(s): ${invalidNames}${validNames ? `. Valid calls also rejected (${validNames})` : ''}. No calls from this response were executed.`,
          timestamp: Date.now(),
        }
        SessionRepository.saveTimelineItem(invalidItem)
        this.callbacks?.onTimelineUpdate(invalidItem)
        if (recoveryAttempts < 3) {
          recoveryAttempts++
          const validCallErrors = parsed.toolCalls.map((call) => ({
            toolCallId: call.id,
            name: call.name,
            output: 'Skipped because another call in this response failed argument validation.',
            isError: true,
          }))
          for (const result of validCallErrors) {
            SessionRepository.saveTimelineItem({
              id: `msg_${Date.now()}_invalid_batch_${result.toolCallId}`,
              sessionId: session.id,
              role: 'tool',
              toolCall: {
                id: result.toolCallId,
                name: result.name,
                args: {},
                status: 'auto_approved',
                result,
              },
              timestamp: Date.now(),
            })
          }
          currentPrompt = buildToolFormatWarningPrompt(
            session.customTools,
            `Invalid tool call arguments: ${parsed.invalidToolCalls.map((call) => `${call.name}: ${call.error}`).join('; ')}. Correct the arguments and retry the intended actions.`,
            getAllPrompts().recoveryPrompt.current,
          )
          continue
        }
        session.status = 'paused'
        session.updatedAt = Date.now()
        SessionRepository.saveSession(session)
        this.callbacks?.onSessionUpdate(session)
        break
      }

      // Post assistant message to timeline
      const assistantItem: TimelineItem = {
        id: `msg_${Date.now()}_a`,
        sessionId: session.id,
        role: 'assistant',
        content: parsed.cleanContent || undefined,
        thinking: parsed.thinking,
        timestamp: Date.now(),
        // `isFinish` is set only after the verification gate passes.
      }
      SessionRepository.saveTimelineItem(assistantItem)
      this.callbacks?.onTimelineUpdate(assistantItem)

      // Only the explicit finish envelope is authoritative completion.
      if (parsed.finished) {
        const verification = inspectVerification(SessionRepository.getTimeline(session.id))
        if (verification.status === 'failed') {
          recoveryAttempts++
          if (recoveryAttempts <= 3) {
            const failedResult = SessionRepository.getTimeline(session.id)
              .filter((item) => item.role === 'tool' && item.toolCall?.result?.isError)
              .slice(-1)[0]?.toolCall?.result
            currentPrompt = `Verification failed. Do not finish yet. Inspect the latest failure, fix the issue, and rerun the relevant check.\n\n${failedResult ? ToolCallParser.formatToolResult(failedResult) : verification.summary}`
            continue
          }
          session.status = 'paused'
          session.updatedAt = Date.now()
          const failedFinish: TimelineItem = {
            id: `msg_${Date.now()}_verification_failed`,
            sessionId: session.id,
            role: 'assistant',
            content: `Agent paused after verification failed repeatedly. ${verification.summary}`,
            verification,
            timestamp: Date.now(),
          }
          SessionRepository.saveTimelineItem(failedFinish)
          this.callbacks?.onTimelineUpdate(failedFinish)
          SessionRepository.saveSession(session)
          this.callbacks?.onSessionUpdate(session)
          break
        }

        // Changed code without any verification command requires an explicit reason
        // (in free-form local decoder mode, never nag Web Chat to "call finish again").
        const changedFiles = SessionRepository.getModifiedFiles(session.id)
        if (
          !usedLocalDecoder &&
          changedFiles.length > 0 &&
          verification.status === 'not_run' &&
          !parsed.verificationJustification
        ) {
          recoveryAttempts++
          if (recoveryAttempts <= 3) {
            const lastResult = SessionRepository.getTimeline(session.id)
              .filter((item) => item.role === 'tool' && item.toolCall?.result)
              .slice(-1)[0]?.toolCall?.result
            currentPrompt = `You changed ${changedFiles.length} file(s) but no verification command was recorded. Run the project's test/typecheck/lint/build command now, or call finish again with {"summary":"...","VerificationJustification":"why verification is not possible here"}.\n\n${lastResult ? ToolCallParser.formatToolResult(lastResult) : verification.summary}`
            continue
          }
          session.status = 'paused'
          session.updatedAt = Date.now()
          const unverifiedFinish: TimelineItem = {
            id: `msg_${Date.now()}_verification_missing`,
            sessionId: session.id,
            role: 'assistant',
            content: `Agent paused: changed ${changedFiles.length} file(s) without running a verification command. ${verification.summary}`,
            verification,
            timestamp: Date.now(),
          }
          SessionRepository.saveTimelineItem(unverifiedFinish)
          this.callbacks?.onTimelineUpdate(unverifiedFinish)
          SessionRepository.saveSession(session)
          this.callbacks?.onSessionUpdate(session)
          break
        }

        if (changedFiles.length) {
          verification.selfReview = await buildSelfReview(
            session.workspacePath,
            changedFiles.map((file) => file.path),
          )
        }
        appendRunLog({
          ts: new Date().toISOString(),
          sessionId: session.id,
          turn: turns,
          event: 'finish',
          durationMs: Date.now() - turnStartedAt,
          finished: true,
        })
        const summary = parsed.cleanContent || 'Task finished.'
        session.status = 'idle'
        session.updatedAt = Date.now()
        const finishItem = SessionRepository.getTimeline(session.id).filter((item) => item.role === 'assistant').at(-1)
        if (finishItem) {
          finishItem.isFinish = true
          finishItem.verification = verification
          finishItem.content = summary
          SessionRepository.saveTimelineItem(finishItem)
          this.callbacks?.onTimelineUpdate(finishItem)
        }
        SessionRepository.saveSession(session)
        this.callbacks?.onSessionUpdate(session)
        break
      }

      // 3. Autonomous recovery checks (If no tool calls are parsed and model didn't finish)
      if (parsed.toolCalls.length === 0) {
        const claimsCompletion = AgentIntentDetector.isClearCompletion(sendResult.text)
        // A generation that stopped part-way is an anomaly, not a formatting
        // problem. Never auto-click Continue and never inject/retry — just
        // notify and pause so the operator decides.
        const isCutOffOrStopped =
          sendResult.wasStopped ||
          (sendResult.continueClickCount ?? 0) > 0 ||
          /\b(stopped|已停止)\b/i.test(sendResult.text)

        if (isCutOffOrStopped) {
          session.status = 'paused'
          session.updatedAt = Date.now()
          updateRunState(session.id, (state) => {
            state.status = 'paused'
          })
          const stoppedItem: TimelineItem = {
            id: `msg_${Date.now()}_stopped`,
            sessionId: session.id,
            role: 'assistant',
            content: `⚠️ **Generation Stopped**: ${session.targetId.toUpperCase()} stopped before completing the response. No action was taken. Review the chat window, then use **Scrape & Continue** when the response is complete.`,
            rawResponse: sendResult.text.slice(0, 8_000),
            timestamp: Date.now(),
          }
          SessionRepository.saveTimelineItem(stoppedItem)
          this.callbacks?.onTimelineUpdate(stoppedItem)
          appendRunLog({
            ts: new Date().toISOString(),
            sessionId: session.id,
            turn: turns,
            event: 'error',
            errorClass: 'generation_stalled',
          })
          SessionRepository.saveSession(session)
          this.callbacks?.onSessionUpdate(session)
          return
        }

        if (parsed.toolCalls.length === 0) {
          // In free-form local decoder mode, Web Chat is NOT required to follow any format.
          // If the local LLM found no workspace actions to run, hand the reply back to the user
          // and stop — NEVER send a "format error" recovery prompt back to Web Chat.
          if (usedLocalDecoder) {
            const verification = inspectVerification(SessionRepository.getTimeline(session.id))
            const changedFiles = SessionRepository.getModifiedFiles(session.id)
            if (changedFiles.length) {
              verification.selfReview = await buildSelfReview(
                session.workspacePath,
                changedFiles.map((file) => file.path),
              )
            }
            session.status = 'idle'
            session.updatedAt = Date.now()
            const finishItem = SessionRepository.getTimeline(session.id).filter((item) => item.role === 'assistant').at(-1)
            if (finishItem) {
              finishItem.isFinish = true
              finishItem.verification = verification
              finishItem.content = parsed.cleanContent || sendResult.text.trim() || 'Done.'
              SessionRepository.saveTimelineItem(finishItem)
              this.callbacks?.onTimelineUpdate(finishItem)
            }
            SessionRepository.saveSession(session)
            this.callbacks?.onSessionUpdate(session)
            break
          }

          if (recoveryAttempts < 3) {
            recoveryAttempts++

            const diagnostic = parsed.diagnostic
            let issue = claimsCompletion
              ? 'The response claims completion without verification evidence or explicit STATUS: DONE.'
              : diagnostic?.message || parsed.formatError || (useFreeFormFlow
                ? 'Your response could not be decoded into concrete workspace actions.'
                : 'Your response did not include a JSON tool call object.')
            if (!diagnostic && AgentDoubtDetector.hasDoubtOrHelplessness(sendResult.text)) {
              issue = 'Agent expressed doubt about tool availability. Notice: all workspace tools listed below are 100% active and autonomous in your session.'
            } else if (!diagnostic && AgentIntentDetector.isVagueOrUnfulfilled(sendResult.text)) {
              issue = 'Your response was conversational or unfulfilled without invoking an active tool.'
            }

            const warnItem: TimelineItem = {
              id: `msg_${Date.now()}_format_warn`,
              sessionId: session.id,
              role: 'assistant',
              content: `⚠️ Format/Execution Issue: ${issue}. Sending targeted recovery prompt (attempt ${recoveryAttempts}/3)...`,
              rawResponse: sendResult.text.slice(0, 8_000),
              timestamp: Date.now(),
            }
            SessionRepository.saveTimelineItem(warnItem)
            this.callbacks?.onTimelineUpdate(warnItem)

            currentPrompt = useFreeFormFlow
              ? [
                  `Respons sebelumnya belum dapat dieksekusi (${issue}).`,
                  'Berikan aksi konkret dalam format biasa:',
                  '- Untuk menulis/mengedit file: tulis `File: <path>` tepat di atas blok kode (gunakan 4 backtick ```` jika file `.md` berisi blok kode di dalamnya).',
                  '- Untuk menjalankan perintah shell: tulis `Run: <command>` atau blok `bash` di bawah `Run:`.',
                  '- Jika tugas sudah selesai sepenuhnya, tulis `STATUS: DONE` diikuti ringkasan singkat.',
                ].join('\n')
              : buildToolFormatWarningPrompt(session.customTools, diagnostic || issue, prompts.recoveryPrompt.current)
            continue
          }

          // If recovery attempts exceeded 3, pause and notify
          session.status = 'paused'
          session.updatedAt = Date.now()
          const stalledItem: TimelineItem = {
            id: `msg_${Date.now()}_stalled`,
            sessionId: session.id,
            role: 'assistant',
            content: usedLocalDecoder
              ? `⚠️ Agent paused: Could not decode web chat LLM reply into actionable steps after 3 recovery attempts.`
              : `⚠️ Agent paused: Web chat LLM failed to reply in tools JSON format after 3 warning attempts.`,
            rawResponse: sendResult.text.slice(0, 8_000),
            timestamp: Date.now(),
          }
          SessionRepository.saveTimelineItem(stalledItem)
          this.callbacks?.onTimelineUpdate(stalledItem)
          SessionRepository.saveSession(session)
          this.callbacks?.onSessionUpdate(session)
          break
        }
      }

      // Reset recovery attempts only after the response is accepted for execution.
      if (toolCallCount + parsed.toolCalls.length > MAX_AGENT_TOOL_CALLS) {
        session.status = 'paused'
        session.updatedAt = Date.now()
        const limitItem: TimelineItem = {
          id: `msg_${Date.now()}_limit`,
          sessionId: session.id,
          role: 'assistant',
          content: `Agent paused because this batch would exceed its run limit of ${MAX_AGENT_TOOL_CALLS} tool calls.`,
          timestamp: Date.now(),
        }
        SessionRepository.saveTimelineItem(limitItem)
        this.callbacks?.onTimelineUpdate(limitItem)
        SessionRepository.saveSession(session)
        this.callbacks?.onSessionUpdate(session)
        break
      }
      toolCallCount += parsed.toolCalls.length

      // Execute each tool call sequentially with delay between calls
      const toolResults: ToolResult[] = []
      let fullFileReadCount = 0
      let wroteFile = false

      const UNBATCHABLE_TOOLS = ['read_file_full', 'copy_file_to_chat', 'read_full_file']
      const hasUnsafeBatch = parsed.toolCalls.length > 1 && parsed.toolCalls.some((call) =>
        UNBATCHABLE_TOOLS.includes(call.name),
      )
      if (hasUnsafeBatch) {
        const names = parsed.toolCalls.map((call) => call.name).join(', ')
        const batchItem: TimelineItem = {
          id: `msg_${Date.now()}_batch_rejected`,
          sessionId: session.id,
          role: 'assistant',
          content: `Rejected unsafe tool batch (${names}); no calls were executed.`,
          timestamp: Date.now(),
        }
        SessionRepository.saveTimelineItem(batchItem)
        this.callbacks?.onTimelineUpdate(batchItem)
        if (recoveryAttempts >= 3) {
          session.status = 'paused'
          session.updatedAt = Date.now()
          SessionRepository.saveSession(session)
          this.callbacks?.onSessionUpdate(session)
          break
        }
        recoveryAttempts++
        if (recoveryAttempts <= 3) {
          currentPrompt = buildToolFormatWarningPrompt(
            session.customTools,
            `Batch contains a tool that cannot be batched (${names}). Full file reads ('read_file_full') cannot be batched with other tool calls; invoke 'read_file_full' individually in its own turn to protect context.`,
            getAllPrompts().recoveryPrompt.current,
          )
          continue
        }
        session.status = 'paused'
        session.updatedAt = Date.now()
        SessionRepository.saveSession(session)
        this.callbacks?.onSessionUpdate(session)
        break
      }
      recoveryAttempts = 0

      let batchHadFailure = false
      let firstFailedToolName = ''

      for (let i = 0; i < parsed.toolCalls.length; i++) {
        if (signal.aborted) break
        if (i > 0) {
          // Pacing: Wait between sequential tool executions (default 150ms for stability)
          await new Promise((resolve) => setTimeout(resolve, toolExecutionDelayMs))
          if (signal.aborted) break
        }
        const call = parsed.toolCalls[i]

        // Selective Fail-Fast: after a preceding mutation/command failure, only skip bash run_command
        // calls; allow remaining file writes, patches, deletes, and reads to continue executing.
        if (batchHadFailure && call.name === 'run_command') {
          toolResults.push({
            toolCallId: call.id,
            name: call.name,
            output: `Skipped: Canceled because preceding action '${firstFailedToolName}' failed.`,
            isError: true,
          })
          continue
        }

        // Context protection: Do not allow read_file_full or copy_file_to_chat to be batched with other tools
        if (call.name === 'read_file_full' || call.name === 'copy_file_to_chat') {
          fullFileReadCount++
          if (parsed.toolCalls.length > 1 || fullFileReadCount > 1) {
            toolResults.push({
              toolCallId: call.id,
              name: call.name,
              output: `Error: '${call.name}' cannot be batched with other tool calls. Run ${call.name} individually in its own turn to protect the context window.`,
              isError: true,
            })
            continue
          }
        }

        // Tool gate: schema + path validation before anything touches the filesystem
        const invalid = validateCall(call, session.workspacePath)
        const isWrite = isMutatingTool(call.name)
        if (invalid) {
          toolResults.push({
            toolCallId: call.id,
            name: call.name,
            output: invalid,
            isError: true,
            errorCode: invalid.match(/^Error: ([a-z_]+):/)?.[1],
          })
          if (isWrite || call.name === 'run_command') {
            batchHadFailure = true
            if (!firstFailedToolName) firstFailedToolName = call.name
          }
          continue
        }
        const argsHash = JSON.stringify(call.arguments)

        // Repetition Guard: Detect identical calls that failed or yielded no matches in previous turns
        const previousDuplicate = recentCalls.find(
          (c) => c.name === call.name && c.argsHash === argsHash
        )

        const isReadBeforeEditError =
          previousDuplicate?.isError &&
          /has not been read in its current form|Call read_file first/i.test(previousDuplicate.output)

        if (
          previousDuplicate &&
          !isReadBeforeEditError &&
          (previousDuplicate.isError ||
            previousDuplicate.output.includes('(No matches found)') ||
            previousDuplicate.output.includes('0 results') ||
            previousDuplicate.output.includes('not found') ||
            previousDuplicate.output.includes('does not exist'))
        ) {
          toolResults.push({
            toolCallId: call.id,
            name: call.name,
            output: `Error: Repetition detected! You executed this exact same tool call '${call.name}' with identical parameters in a previous turn, which returned: "${previousDuplicate.output.slice(0, 120)}...". Do NOT repeat identical commands or searches. Change your search query, check a different directory, or read the target file directly.`,
            isError: true,
          })
          continue
        }

        // Reread guard: first redundant full reread is allowed with a warning, further ones are blocked
        const target: string | undefined = call.arguments.AbsolutePath ?? call.arguments.TargetFile
        const isFullRead =
          call.name === 'read_file_full' ||
          call.name === 'copy_file_to_chat' ||
          (call.name === 'read_file' && !call.arguments.StartLine && !call.arguments.EndLine)
        let rereadWarn = ''
        if (isFullRead && target) {
          const verdict = checkReread(session.id, target)
          if (verdict === 'block') {
            toolResults.push({
              toolCallId: call.id,
              name: call.name,
              output: `Error: ${target} is unchanged since you last read it; its full content is already in your context. Use it, or edit the file directly.`,
              isError: true,
            })
            continue
          }
          if (verdict === 'warn') {
            rereadWarn = `\n[warning: this file was unchanged since you last read it. Do not reread files you already have; further rereads of unchanged files will be blocked.]`
          }
        }

        this.emitActivity(session, 'executing_tools', 'Executing tool...', call.name)
        const result = await this.processToolCall(session, call, signal, isPlanMode)
        // Failed search-block edit: the model legitimately needs to look at the file again
        if (call.name === 'replace_file_content' && result.isError && target) forget(session.id, target)
        if (!result.isError && target && (isFullRead || isWrite || call.name === 'read_file')) {
          if (isWrite) {
            forget(session.id, target)
            wroteFile = true
          }
          const info = fileInfo(target)
          if (info) result.output += `\n[sha256=${info.sha} bytes=${info.bytes}]`
        }
        result.output += rereadWarn
        toolResults.push(result)
        recentCalls.push({
          name: call.name,
          argsHash,
          output: result.output,
          isError: result.isError,
        })
        if (recentCalls.length > 20) recentCalls.shift()

        // Selective Fail-Fast: mark batch failure so subsequent run_command calls are skipped,
        // while remaining file writes/patches/reads in the same turn continue to execute.
        const isMutation = isWrite || call.name === 'run_command'
        if (result.isError && isMutation) {
          batchHadFailure = true
          if (!firstFailedToolName) firstFailedToolName = call.name
        }

        // Pacing: Brief stability pause after tool execution
        await new Promise((resolve) => setTimeout(resolve, toolExecutionDelayMs))
        if (signal.aborted) break
      }

      if (signal.aborted) break

      // Opt-in post-write validation: append typecheck result to the last tool result
      if (wroteFile && session.customTools?.enablePostWriteCheck && toolResults.length) {
        this.emitActivity(session, 'verifying_result', 'Verifying result...', 'typecheck')
        const report = await typecheck(session.workspacePath, getExtendedEnv())
        if (report) toolResults[toolResults.length - 1].output += `\n${report}`
      }

      if (signal.aborted) break

      appendRunLog({
        ts: new Date().toISOString(),
        sessionId: session.id,
        turn: turns,
        event: 'tools',
        results: toolResults.map((result) => ({
          name: result.name,
          isError: result.isError,
          errorCode: result.errorCode,
          outputChars: result.output.length,
        })),
        durationMs: Date.now() - turnStartedAt,
      })

      // 4.5. Post-mutation integrity gate: verify written/patched files are not empty/corrupt.
      if (usedLocalDecoder && recoveryAttempts < 3) {
        const mutatedPaths = new Set<string>()
        for (let i = 0; i < parsed.toolCalls.length; i++) {
          const call = parsed.toolCalls[i]
          const res = toolResults[i]
          if (!res || res.isError) continue
          if (call.name === 'write_file' || call.name === 'replace_file_content' || call.name === 'apply_patch') {
            const rawTarget = typeof call.arguments?.TargetFile === 'string' ? call.arguments.TargetFile : ''
            if (rawTarget) {
              mutatedPaths.add(
                path.isAbsolute(rawTarget) ? rawTarget : path.join(session.workspacePath, rawTarget),
              )
            }
          }
        }
        if (mutatedPaths.size > 0) {
          this.emitActivity(session, 'verifying_result', 'Verifying result...', 'file integrity')
          const integrityIssues: FileIntegrityResult[] = []
          for (const filePath of mutatedPaths) {
            const check = checkFileIntegrity(filePath)
            if (!check.ok) integrityIssues.push(check)
          }
          if (integrityIssues.length > 0) {
            recoveryAttempts++
            const noteItem: TimelineItem = {
              id: `msg_${Date.now()}_integrity_warn`,
              sessionId: session.id,
              role: 'assistant',
              content: `⚠️ Integrity check menemukan masalah pada ${integrityIssues.length} file — mengirim laporan error ke Web Chat untuk perbaikan.`,
              timestamp: Date.now(),
            }
            SessionRepository.saveTimelineItem(noteItem)
            this.callbacks?.onTimelineUpdate(noteItem)
            currentPrompt = buildErrorFollowUpPrompt({
              workspaceRoot: session.workspacePath,
              integrityIssues,
              failedResults: toolResults.filter((r) => r.isError),
            })
            continue
          }
        }
      }

      // 5. Post-execution decision: in local decoder mode, let local LLM decide
      // whether to execute `finish` (with summary/usage) or generate a natural follow-up prompt.
      if (usedLocalDecoder) {
        const activeFollowUpDecider: LocalFollowUpDeciderFn | undefined =
          localFollowUpDecider ?? (modelTurn || process.env.VITEST ? undefined : decideFollowUpWithLocalLlm)

        let decisionResult: { decision: 'finish' | 'follow_up'; summary?: string; followUpPrompt?: string }
        if (activeFollowUpDecider) {
          this.emitActivity(session, 'deciding_next', 'Deciding next step...')
          const decided = await activeFollowUpDecider({
            userTask: loadRunState(session.id).task || prompt.slice(0, 400),
            webChatResponse: sendResult.text,
            executedCalls: parsed.toolCalls,
            toolResults,
            signal,
          })
          decisionResult = decided.ok && decided.data
            ? decided.data
            : { decision: 'follow_up', followUpPrompt: formatNaturalToolResults(toolResults, parsed.toolCalls) }
        } else {
          // Deterministic fallback for unit tests that pass localDecoder without localFollowUpDecider
          const FOLLOW_UP_REQUIRED_TOOLS = new Set([
            'read_file', 'read_file_full', 'copy_file_to_chat', 'grep_search', 'glob',
            'list_directory', 'ask_user', 'git_status', 'git_diff', 'git_log',
            'gitnexus_query', 'gitnexus_context', 'read_skill', 'check_capabilities', 'read_process',
          ])
          const allSucceeded = toolResults.length > 0 && toolResults.every((r) => !r.isError)
          const hasFollowUpTool = parsed.toolCalls.some((c) => FOLLOW_UP_REQUIRED_TOOLS.has(c.name))
          const ranVerificationThisTurn = parsed.toolCalls.some(
            (c) => c.name === 'run_command' && isVerificationCommand(String(c.arguments?.CommandLine ?? '')),
          )
          if (allSucceeded && !hasFollowUpTool && ranVerificationThisTurn) {
            decisionResult = {
              decision: 'finish',
              summary: parsed.cleanContent || 'Changes applied and verified.',
            }
          } else {
            decisionResult = {
              decision: 'follow_up',
              followUpPrompt: formatNaturalToolResults(toolResults, parsed.toolCalls),
            }
          }
        }

        if (decisionResult.decision === 'finish') {
          this.emitActivity(session, 'verifying_result', 'Verifying result...')
          const verification = inspectVerification(SessionRepository.getTimeline(session.id))
          const changedFiles = SessionRepository.getModifiedFiles(session.id)
          if (changedFiles.length) {
            verification.selfReview = await buildSelfReview(
              session.workspacePath,
              changedFiles.map((file) => file.path),
            )
          }
          const summaryText = decisionResult.summary || parsed.cleanContent || 'Changes applied and verified.'

          appendRunLog({
            ts: new Date().toISOString(),
            sessionId: session.id,
            turn: turns,
            event: 'finish',
            durationMs: Date.now() - turnStartedAt,
            finished: true,
          })
          session.status = 'idle'
          session.updatedAt = Date.now()
          const finishItem: TimelineItem = {
            id: `msg_${Date.now()}_autofinish`,
            sessionId: session.id,
            role: 'assistant',
            content: summaryText,
            isFinish: true,
            verification,
            timestamp: Date.now(),
          }
          SessionRepository.saveTimelineItem(finishItem)
          this.callbacks?.onTimelineUpdate(finishItem)
          SessionRepository.saveSession(session)
          this.callbacks?.onSessionUpdate(session)
          this.emitActivity(session, 'idle', '')
          break
        }

        currentPrompt = redactSecrets(
          truncateHeadTail(
            stripAnsi(decisionResult.followUpPrompt || formatNaturalToolResults(toolResults)),
            MAX_TURN_RESULTS_CHARS,
          ),
        )
        continue
      }

      // Legacy path (used by mocked JSON unit tests): format tool results into Markdown for next turn
      let remainingResultBudget = MAX_TURN_RESULTS_CHARS
      const nextTurnMarkdown = toolResults.map((result) => {
        const formatted = ToolCallParser.formatToolResult({
          ...result,
          output: redactSecrets(truncateToolResult(stripAnsi(result.output))),
        })
        if (formatted.length <= remainingResultBudget) {
          remainingResultBudget -= formatted.length
          return formatted
        }
        if (remainingResultBudget <= 0) return ''
        const bounded = truncateToolResult(formatted.slice(0, remainingResultBudget))
        remainingResultBudget = 0
        return bounded
      }).filter(Boolean).join('\n\n')
      currentPrompt = nextTurnMarkdown
    }
  }

  /**
   * Process a single tool call: permission evaluation, approval wait, execution, diff calculation.
   */
  private static async processToolCall(session: Session, call: ToolCall, signal: AbortSignal, isPlanMode: boolean = false): Promise<ToolResult> {
    const perm = PermissionGateway.evaluate(call, session.autoApprove, session.customTools, isPlanMode)

    if (perm.isDisabled) {
      return {
        toolCallId: call.id,
        name: call.name,
        output: `Error: ${perm.reason || `Tool '${call.name}' is disabled in Custom Tools settings.`}`,
        isError: true,
      }
    }

    // Compute diff preview if file tool
    let diffPreview: any = undefined
    if (call.name === 'write_file') {
      const targetFile = path.isAbsolute(call.arguments.TargetFile)
        ? call.arguments.TargetFile
        : path.join(session.workspacePath, call.arguments.TargetFile)
      diffPreview = FilesystemTools.previewWriteFile(targetFile, call.arguments.CodeContent || '')
    } else if (call.name === 'replace_file_content') {
      const targetFile = path.isAbsolute(call.arguments.TargetFile)
        ? call.arguments.TargetFile
        : path.join(session.workspacePath, call.arguments.TargetFile)
      const preview = FilesystemTools.previewReplaceFileContent(
        targetFile,
        call.arguments.TargetContent || '',
        call.arguments.ReplacementContent || '',
        call.arguments.Occurrence,
      )
      diffPreview = preview.diff
    }

    const toolItem: TimelineItem = {
      id: `msg_${Date.now()}_tool_${call.name}`,
      sessionId: session.id,
      role: 'tool',
      toolCall: {
        id: call.id,
        name: call.name,
        args: call.arguments,
        status: perm.requiresApproval ? 'pending' : 'auto_approved',
        diff: diffPreview,
      },
      timestamp: Date.now(),
    }
    SessionRepository.saveTimelineItem(toolItem)
    this.callbacks?.onTimelineUpdate(toolItem)

    // Wait for user approval if needed
    if (perm.requiresApproval) {
      session.status = 'paused'
      SessionRepository.saveSession(session)
      this.callbacks?.onSessionUpdate(session)

      const approved = await waitForUser<boolean>(
        (resolve) => this.pendingApprovals.set(call.id, { sessionId: session.id, resolve }),
        signal,
        false,
      )

      this.pendingApprovals.delete(call.id)

      if (signal.aborted) {
        return {
          toolCallId: call.id,
          name: call.name,
          output: 'Tool execution cancelled.',
          isError: true,
        }
      }

      if (!approved) {
        if (toolItem.toolCall) toolItem.toolCall.status = 'rejected'
        SessionRepository.saveTimelineItem(toolItem)
        this.callbacks?.onTimelineUpdate(toolItem)

        session.status = 'running'
        SessionRepository.saveSession(session)
        this.callbacks?.onSessionUpdate(session)

        return {
          toolCallId: call.id,
          name: call.name,
          output: 'User rejected this tool execution request.',
          isError: true,
        }
      }

      if (toolItem.toolCall) toolItem.toolCall.status = 'approved'
      SessionRepository.saveTimelineItem(toolItem)
      this.callbacks?.onTimelineUpdate(toolItem)

      session.status = 'running'
      SessionRepository.saveSession(session)
      this.callbacks?.onSessionUpdate(session)
    }

    // Execute tool
    let result: ToolResult

    if (call.name === 'run_command') {
      const cmd = call.arguments.CommandLine
      const cwd = call.arguments.Cwd
        ? path.isAbsolute(call.arguments.Cwd)
          ? call.arguments.Cwd
          : path.join(session.workspacePath, call.arguments.Cwd)
        : session.workspacePath

      const MAX_STREAM_CHARS = 100_000
      let streamAcc = ''
      result = await this.runner.run(call.id, cmd, {
        cwd,
        signal,
        onChunk: (chunk) => {
          streamAcc = (streamAcc + chunk).slice(-MAX_STREAM_CHARS)
          this.callbacks?.onTerminalChunk({ toolCallId: call.id, chunk })
        },
      })
      if (toolItem.toolCall) toolItem.toolCall.terminalStream = streamAcc
      // If the model read a single file cleanly via `cat [-n] <file>`, register it as read
      // so subsequent replace_file_content/apply_patch calls don't fail with "has not been read".
      if (!result.isError && typeof cmd === 'string') {
        const catMatch = cmd.trim().match(/^cat(?:\s+-n)?\s+["']?([^"'|;&><\s]+)["']?$/)
        if (catMatch) {
          const absCat = path.isAbsolute(catMatch[1])
            ? path.normalize(catMatch[1])
            : path.resolve(cwd, catMatch[1])
          const rel = path.relative(session.workspacePath, absCat)
          try {
            if (!rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(absCat) && fs.statSync(absCat).isFile()) {
              recordRead(session.id, absCat)
            }
          } catch {}
        }
      }
    } else if (call.name === 'read_file') {
      const targetFile = path.isAbsolute(call.arguments.AbsolutePath)
        ? call.arguments.AbsolutePath
        : path.join(session.workspacePath, call.arguments.AbsolutePath)
      result = call.arguments.Outline
        ? FilesystemTools.readFileOutline(call.id, targetFile)
        : FilesystemTools.readFile(call.id, targetFile, call.arguments.StartLine, call.arguments.EndLine)
      if (!result.isError) recordRead(session.id, targetFile)
    } else if (call.name === 'write_file') {
      const targetFile = path.isAbsolute(call.arguments.TargetFile)
        ? call.arguments.TargetFile
        : path.join(session.workspacePath, call.arguments.TargetFile)

      // Read-before-write: never overwrite an existing file the model has not seen.
      if (fs.existsSync(targetFile) && call.arguments.Overwrite !== true) {
        const reason = hasReadCurrentVersion(session.id, targetFile)
          ? `Error: ${targetFile} already exists. Call read_file first, then pass "Overwrite": true only if a full replacement is intended. Prefer replace_file_content for a targeted edit.`
          : `Error: ${targetFile} already exists and its current version has not been read. Call read_file on it first (or pass "Overwrite": true explicitly for a full overwrite).`
        result = { toolCallId: call.id, name: call.name, output: reason, isError: true }
      } else {
        try {
          const turnIndex = SessionRepository.getTimeline(session.id).length
          await createCheckpoint(session.workspacePath, session.id, turnIndex)
        } catch {}
        result = FilesystemTools.writeFile(call.id, targetFile, call.arguments.CodeContent || '', call.arguments.Overwrite === true)
        if (!result.isError) forget(session.id, targetFile)
      }
      if (!result.isError && diffPreview) {
        SessionRepository.recordModifiedFile(session.id, {
          path: targetFile,
          status: diffPreview.oldContent ? 'modified' : 'added',
          additions: diffPreview.additions,
          deletions: diffPreview.deletions,
          oldContent: diffPreview.oldContent,
          newContent: diffPreview.newContent,
        })
      }
    } else if (call.name === 'replace_file_content') {
      const targetFile = path.isAbsolute(call.arguments.TargetFile)
        ? call.arguments.TargetFile
        : path.join(session.workspacePath, call.arguments.TargetFile)
      if (fs.existsSync(targetFile) && !hasReadCurrentVersion(session.id, targetFile)) {
        result = {
          toolCallId: call.id,
          name: call.name,
          output: `Error: ${targetFile} has not been read in its current form. Call read_file on it first, then retry the replacement.`,
          isError: true,
        }
      } else {
        try {
          const turnIndex = SessionRepository.getTimeline(session.id).length
          await createCheckpoint(session.workspacePath, session.id, turnIndex)
        } catch {}
        result = FilesystemTools.replaceFileContent(
          call.id,
          targetFile,
          call.arguments.TargetContent || '',
          call.arguments.ReplacementContent || '',
          call.arguments.Occurrence,
        )
        if (!result.isError) forget(session.id, targetFile)
      }
      if (!result.isError && diffPreview) {
        SessionRepository.recordModifiedFile(session.id, {
          path: targetFile,
          status: 'modified',
          additions: diffPreview.additions,
          deletions: diffPreview.deletions,
          oldContent: diffPreview.oldContent,
          newContent: diffPreview.newContent,
        })
      }
    } else if (call.name === 'apply_patch') {
      const targetFile = path.isAbsolute(call.arguments.TargetFile)
        ? call.arguments.TargetFile
        : path.join(session.workspacePath, call.arguments.TargetFile)
      if (!fs.existsSync(targetFile)) {
        result = {
          toolCallId: call.id,
          name: call.name,
          output: `Error: ${targetFile} does not exist. Use write_file to create it first.`,
          isError: true,
        }
      } else {
        try {
          const turnIndex = SessionRepository.getTimeline(session.id).length
          await createCheckpoint(session.workspacePath, session.id, turnIndex)
        } catch {}
        const before = fs.readFileSync(targetFile, 'utf-8')
        result = FilesystemTools.applyPatch(call.id, targetFile, call.arguments.Edits || [])
        if (!result.isError) {
          forget(session.id, targetFile)
          const diff = FilesystemTools.computeDiff(
            targetFile,
            before,
            fs.readFileSync(targetFile, 'utf-8'),
          )
          SessionRepository.recordModifiedFile(session.id, {
            path: targetFile,
            status: 'modified',
            additions: diff.additions,
            deletions: diff.deletions,
            oldContent: diff.oldContent,
            newContent: diff.newContent,
          })
        }
      }
    } else if (call.name === 'multi_edit') {
      const edits = (Array.isArray(call.arguments.Edits) ? call.arguments.Edits : []).map((edit: any) => ({
        TargetFile: path.isAbsolute(edit.TargetFile) ? edit.TargetFile : path.join(session.workspacePath, edit.TargetFile),
        TargetContent: edit.TargetContent || '',
        ReplacementContent: edit.ReplacementContent || '',
        Occurrence: edit.Occurrence,
      }))
      const unread = edits.find(
        (edit: any) => fs.existsSync(edit.TargetFile) && !hasReadCurrentVersion(session.id, edit.TargetFile),
      )
      if (!edits.length) {
        result = { toolCallId: call.id, name: call.name, output: 'Error: Edits must be a non-empty array.', isError: true }
      } else if (unread) {
        result = {
          toolCallId: call.id,
          name: call.name,
          output: `Error: ${unread.TargetFile} has not been read in its current form. Read every target file first.`,
          isError: true,
        }
      } else {
        try {
          const turnIndex = SessionRepository.getTimeline(session.id).length
          await createCheckpoint(session.workspacePath, session.id, turnIndex)
        } catch {}
        const beforeContents = new Map<string, string>()
        for (const edit of edits) {
          if (!beforeContents.has(edit.TargetFile)) {
            beforeContents.set(
              edit.TargetFile,
              fs.existsSync(edit.TargetFile) ? fs.readFileSync(edit.TargetFile, 'utf-8') : '',
            )
          }
        }
        result = FilesystemTools.multiEdit(call.id, edits)
        if (!result.isError) {
          for (const edit of edits) {
            forget(session.id, edit.TargetFile)
            const diff = FilesystemTools.computeDiff(
              edit.TargetFile,
              beforeContents.get(edit.TargetFile) ?? '',
              fs.readFileSync(edit.TargetFile, 'utf-8'),
            )
            SessionRepository.recordModifiedFile(session.id, {
              path: edit.TargetFile,
              status: 'modified',
              additions: diff.additions,
              deletions: diff.deletions,
              oldContent: diff.oldContent,
              newContent: diff.newContent,
            })
          }
        }
      }
    } else if (call.name === 'move_file') {
      const source = path.isAbsolute(call.arguments.SourcePath)
        ? call.arguments.SourcePath
        : path.join(session.workspacePath, call.arguments.SourcePath)
      const target = path.isAbsolute(call.arguments.TargetPath)
        ? call.arguments.TargetPath
        : path.join(session.workspacePath, call.arguments.TargetPath)
      try {
        const turnIndex = SessionRepository.getTimeline(session.id).length
        await createCheckpoint(session.workspacePath, session.id, turnIndex)
      } catch {}
      result = FilesystemTools.moveFile(call.id, source, target)
      if (!result.isError) {
        forget(session.id, source)
        forget(session.id, target)
        SessionRepository.recordModifiedFile(session.id, {
          path: source,
          status: 'deleted',
          additions: 0,
          deletions: 0,
        })
        SessionRepository.recordModifiedFile(session.id, {
          path: target,
          status: 'added',
          additions: 0,
          deletions: 0,
        })
      }
    } else if (call.name === 'delete_file') {
      const target = path.isAbsolute(call.arguments.TargetFile)
        ? call.arguments.TargetFile
        : path.join(session.workspacePath, call.arguments.TargetFile)
      try {
        const turnIndex = SessionRepository.getTimeline(session.id).length
        await createCheckpoint(session.workspacePath, session.id, turnIndex)
      } catch {}
      result = FilesystemTools.deleteFile(call.id, target)
      if (!result.isError) {
        forget(session.id, target)
        SessionRepository.recordModifiedFile(session.id, {
          path: target,
          status: 'deleted',
          additions: 0,
          deletions: 0,
        })
      }
    } else if (call.name === 'glob') {
      const root = call.arguments.Path
        ? path.isAbsolute(call.arguments.Path)
          ? call.arguments.Path
          : path.join(session.workspacePath, call.arguments.Path)
        : session.workspacePath
      result = FilesystemTools.globSearch(call.id, root, call.arguments.Pattern || '', call.arguments.MaxResults)
    } else if (call.name === 'git_status') {
      const cwd = call.arguments.Cwd
        ? path.isAbsolute(call.arguments.Cwd)
          ? call.arguments.Cwd
          : path.join(session.workspacePath, call.arguments.Cwd)
        : session.workspacePath
      result = await GitTools.status(call.id, cwd)
    } else if (call.name === 'git_diff') {
      const cwd = call.arguments.Cwd
        ? path.isAbsolute(call.arguments.Cwd)
          ? call.arguments.Cwd
          : path.join(session.workspacePath, call.arguments.Cwd)
        : session.workspacePath
      const targetPath = call.arguments.Path
        ? path.isAbsolute(call.arguments.Path)
          ? call.arguments.Path
          : path.join(session.workspacePath, call.arguments.Path)
        : undefined
      result = await GitTools.diff(call.id, cwd, targetPath, call.arguments.Staged)
    } else if (call.name === 'git_commit') {
      const cwd = call.arguments.Cwd
        ? path.isAbsolute(call.arguments.Cwd)
          ? call.arguments.Cwd
          : path.join(session.workspacePath, call.arguments.Cwd)
        : session.workspacePath
      result = await GitTools.commit(call.id, cwd, call.arguments.Message || '', call.arguments.Files)
    } else if (call.name === 'start_process') {
      const cwd = call.arguments.Cwd
        ? path.isAbsolute(call.arguments.Cwd)
          ? call.arguments.Cwd
          : path.join(session.workspacePath, call.arguments.Cwd)
        : session.workspacePath
      try {
        const proc = ProcessManager.start(call.arguments.CommandLine || '', cwd, call.arguments.Name)
        result = {
          toolCallId: call.id,
          name: call.name,
          output: `Started ${proc.id} (${proc.name})${proc.pid ? ` pid=${proc.pid}` : ''}. Use read_process with ProcessId="${proc.id}" to inspect output.`,
          isError: false,
        }
      } catch (err: any) {
        result = { toolCallId: call.id, name: call.name, output: `Error starting process: ${err.message}`, isError: true }
      }
    } else if (call.name === 'read_process') {
      const found = ProcessManager.read(String(call.arguments.ProcessId || ''), call.arguments.TailLines)
      result = found.found
        ? {
            toolCallId: call.id,
            name: call.name,
            output: `Process ${found.process!.id} (${found.process!.name})${found.process!.exitCode !== undefined ? ` exited ${found.process!.exitCode}` : ' running'}:\n${found.text}`,
            isError: false,
          }
        : {
            toolCallId: call.id,
            name: call.name,
            output: `Error: unknown process id "${call.arguments.ProcessId}".`,
            isError: true,
          }
    } else if (call.name === 'kill_process') {
      const killed = ProcessManager.kill(String(call.arguments.ProcessId || ''))
      result = {
        toolCallId: call.id,
        name: call.name,
        output: killed ? 'Process stopped.' : `Error: process "${call.arguments.ProcessId}" is not running.`,
        isError: !killed,
      }
    } else if (call.name === 'todo_write') {
      const todos = (Array.isArray(call.arguments.Todos) ? call.arguments.Todos : [])
        .filter((item: any) => item && typeof item.text === 'string')
        .map((item: any) => ({
          text: String(item.text).slice(0, 300),
          status: (['pending', 'in_progress', 'done'].includes(item.status)
            ? item.status
            : 'pending') as 'pending' | 'in_progress' | 'done',
        }))
      updateRunState(session.id, (state) => {
        state.todo = todos
      })
      result = {
        toolCallId: call.id,
        name: call.name,
        output: `Todo list updated (${todos.filter((t: any) => t.status === 'done').length}/${todos.length} done).`,
        isError: false,
      }
    } else if (call.name === 'list_directory') {
      const targetDir = call.arguments.DirectoryPath
        ? path.isAbsolute(call.arguments.DirectoryPath)
          ? call.arguments.DirectoryPath
          : path.join(session.workspacePath, call.arguments.DirectoryPath)
        : session.workspacePath
      result = DirectoryExplorer.listDirectory(call.id, targetDir, call.arguments.Recursive, call.arguments.Depth)
    } else if (call.name === 'read_file_full') {
      const targetFile = path.isAbsolute(call.arguments.AbsolutePath)
        ? call.arguments.AbsolutePath
        : path.join(session.workspacePath, call.arguments.AbsolutePath)
      result = CustomToolsService.readFileFull(call.id, targetFile)
      if (!result.isError) recordRead(session.id, targetFile)
    } else if (call.name === 'copy_file_to_chat') {
      const targetFile = path.isAbsolute(call.arguments.AbsolutePath)
        ? call.arguments.AbsolutePath
        : path.join(session.workspacePath, call.arguments.AbsolutePath)
      result = CustomToolsService.copyFileToChat(call.id, targetFile)
    } else if (call.name === 'gitnexus_query') {
      result = await CustomToolsService.gitnexusQuery(call.id, session.workspacePath, call.arguments.Query || '')
    } else if (call.name === 'gitnexus_context') {
      result = await CustomToolsService.gitnexusContext(call.id, session.workspacePath, call.arguments.Target || '')
    } else if (call.name === 'grep_search') {
      result = await CustomToolsService.grepSearch(
        call.id,
        session.workspacePath,
        call.arguments.Query || '',
        call.arguments.Path,
        {
          glob: call.arguments.Glob,
          context: call.arguments.Context,
          maxResults: call.arguments.MaxResults,
        },
      )
    } else if (call.name === 'check_capabilities') {
      result = CustomToolsService.checkCapabilities(call.id, session.workspacePath, session.customTools)
    } else if (call.name === 'read_skill') {
      const skillName =
        call.arguments.Name ||
        call.arguments.name ||
        call.arguments.skill ||
        call.arguments.skill_name ||
        call.arguments.SkillName ||
        ''
      result = SkillsService.readSkill(call.id, session.workspacePath, skillName)
    } else if (call.name === 'ask_user') {
      const answer = await waitForUser<string>(
        (resolve) => this.pendingUserInputs.set(call.id, { sessionId: session.id, resolve }),
        signal,
        '',
      )
      this.pendingUserInputs.delete(call.id)
      if (signal.aborted) {
        return {
          toolCallId: call.id,
          name: call.name,
          output: 'User input request cancelled.',
          isError: true,
        }
      }
      result = {
        toolCallId: call.id,
        name: 'ask_user',
        output: answer,
        isError: false,
      }
    } else {
      result = {
        toolCallId: call.id,
        name: call.name,
        output: `Error: Unknown tool '${call.name}'`,
        isError: true,
      }
    }

    if (toolItem.toolCall) {
      toolItem.toolCall.result = result
    }
    SessionRepository.saveTimelineItem(toolItem)
    this.callbacks?.onTimelineUpdate(toolItem)

    // Mirror the execution into durable run state. This is the authoritative
    // record the next turn (or a resumed run) is built from.
    const statePath =
      call.arguments.TargetFile || call.arguments.AbsolutePath || call.arguments.SourcePath
    updateRunState(session.id, (state) => {
      if (call.name === 'run_command') {
        recordCommand(state, String(call.arguments.CommandLine ?? ''), result.exitCode)
      }
      if (statePath && (call.name === 'read_file' || call.name === 'read_file_full')) {
        if (!result.isError) recordFilesRead(state, String(statePath), fileInfo(String(statePath))?.sha)
      }
      if (
        statePath &&
        !result.isError &&
        (call.name === 'write_file' ||
          call.name === 'replace_file_content' ||
          call.name === 'apply_patch' ||
          call.name === 'multi_edit')
      ) {
        recordFilesModified(state, String(statePath))
        state.filesRead = state.filesRead.filter((f) => f.path !== String(statePath))
      }
      if (result.isError) {
        recordOpenError(state, `${call.name}: ${firstLine(result.output)}`)
      }
    })

    return result
  }

  static approveToolCall(toolCallId: string): void {
    const pending = this.pendingApprovals.get(toolCallId)
    if (pending) pending.resolve(true)
  }

  static rejectToolCall(toolCallId: string): void {
    const pending = this.pendingApprovals.get(toolCallId)
    if (pending) pending.resolve(false)
  }

  static respondToUserInput(toolCallId: string, answer: string): void {
    const pending = this.pendingUserInputs.get(toolCallId)
    if (pending) pending.resolve(answer)
  }

  static hasActiveSession(sessionId: string): boolean {
    return this.activeSessions.has(sessionId)
  }

  static abortAgent(sessionId: string): void {
    cancelWebChat(chatKeyForSession(sessionId))
    const session = this.activeSessions.get(sessionId)
    if (session) {
      session.abortController.abort()
      this.activeSessions.delete(sessionId)
    }
    // Unblock a loop waiting on approval / ask_user so it can observe the abort
    for (const [id, p] of this.pendingApprovals) if (p.sessionId === sessionId) p.resolve(false)
    for (const [id, p] of this.pendingUserInputs) if (p.sessionId === sessionId) p.resolve('')
  }

  static abortAll(): void {
    cancelWebChat()
    for (const [sessionId, session] of this.activeSessions) {
      session.abortController.abort()
      const s = SessionRepository.getSessionById(sessionId)
      if (s && s.status === 'running') {
        s.status = 'idle'
        const stopItem: TimelineItem = {
          id: `item_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          sessionId,
          role: 'assistant',
          content: '⏹ Stopped on application exit.',
          timestamp: Date.now(),
        }
        SessionRepository.saveTimelineItem(stopItem)
        SessionRepository.saveSession(s)
      }
    }
    this.activeSessions.clear()
    for (const [, p] of this.pendingApprovals) p.resolve(false)
    this.pendingApprovals.clear()
    for (const [, p] of this.pendingUserInputs) p.resolve('')
    this.pendingUserInputs.clear()
  }

  /**
   * Scrape the latest assistant response from the session's web chat window and
   * decode/execute it directly inside the agent loop (without re-sending it as a user message).
   */
  static async scrapeAndContinue(sessionId: string): Promise<WebChatSendResult> {
    const session = SessionRepository.getSessionById(sessionId)
    if (!session) return { ok: false, error: `Session ${sessionId} not found.` }

    const releaseLock = this.sessionLock.tryAcquire(sessionId)
    if (!releaseLock) {
      return { ok: false, error: 'A run is already active for this session.' }
    }

    let result = await scrapeWebChatResponse(chatKeyForSession(sessionId))
    if (!result.ok && result.error?.startsWith('No open web chat window') && session.targetId) {
      result = await scrapeWebChatResponse(session.targetId)
    }
    if (!result.ok || !result.text || !result.text.trim()) {
      releaseLock()
      const failItem: TimelineItem = {
        id: `msg_${Date.now()}_scrape_fail`,
        sessionId,
        role: 'assistant',
        content: `⚠️ Scrape & Continue failed: ${result.error ?? 'no response found in the chat window.'}`,
        timestamp: Date.now(),
      }
      SessionRepository.saveTimelineItem(failItem)
      this.callbacks?.onTimelineUpdate(failItem)
      return result
    }

    const item: TimelineItem = {
      id: `msg_${Date.now()}_scraped`,
      sessionId,
      role: 'assistant',
      content: `📥 Scraped latest response from ${session.targetId.toUpperCase()} — decoding and continuing loop.`,
      timestamp: Date.now(),
    }
    SessionRepository.saveTimelineItem(item)
    this.callbacks?.onTimelineUpdate(item)

    session.status = 'running'
    session.updatedAt = Date.now()
    SessionRepository.saveSession(session)
    this.callbacks?.onSessionUpdate(session)

    const abortController = new AbortController()
    this.activeSessions.set(sessionId, { abortController })

    void (async () => {
      try {
        await this.runLoop(session, '', abortController.signal, false, undefined, undefined, result)
      } catch (err: any) {
        if (abortController.signal.aborted) {
          session.status = 'paused'
        } else {
          session.status = 'error'
          const errorItem: TimelineItem = {
            id: `msg_${Date.now()}_scrape_err`,
            sessionId,
            role: 'assistant',
            content: `⚠️ Error resuming from scraped response: ${err?.message || String(err)}`,
            timestamp: Date.now(),
          }
          SessionRepository.saveTimelineItem(errorItem)
          this.callbacks?.onTimelineUpdate(errorItem)
        }
        SessionRepository.saveSession(session)
        this.callbacks?.onSessionUpdate(session)
      } finally {
        this.activeSessions.delete(sessionId)
        if (abortController.signal.aborted) {
          session.status = 'idle'
          session.updatedAt = Date.now()
          SessionRepository.saveSession(session)
          this.callbacks?.onSessionUpdate(session)
        }
        updateRunState(sessionId, (state) => {
          if (state.status !== 'running') return
          if (session.status === 'paused' || session.status === 'error') {
            state.status = 'paused'
          } else if (session.status === 'idle') {
            state.status = 'done'
          }
        })
        releaseLock()
        this.drainQueue(sessionId)
      }
    })()

    return result
  }

  static async rollbackTurn(sessionId: string, turnIndex: number): Promise<boolean> {
    const session = SessionRepository.getSessionById(sessionId)
    if (!session) return false
    return restoreCheckpoint(session.workspacePath, sessionId, turnIndex)
  }

  /** Restore the most recent checkpoint recorded for this session. */
  static async rollbackLastTurn(sessionId: string): Promise<boolean> {
    const session = SessionRepository.getSessionById(sessionId)
    if (!session) return false
    const refs = await runGit(session.workspacePath, [
      'for-each-ref',
      '--format=%(refname)',
      `refs/abpp/checkpoints/${sessionId}`,
    ])
    if (!refs.ok) return false
    const turnIndexes = refs.stdout
      .split('\n')
      .filter(Boolean)
      .map((ref) => Number(ref.match(/turn-(\d+)$/)?.[1]))
      .filter((value) => Number.isFinite(value))
    if (!turnIndexes.length) return false
    return restoreCheckpoint(session.workspacePath, sessionId, Math.max(...turnIndexes))
  }
}

export function truncateToolResult(output: string): string {
  return truncateHeadTail(output, MAX_TOOL_RESULT_CHARS)
}

function firstLine(text: string): string {
  return text.split('\n').find((line) => line.trim())?.slice(0, 300) ?? ''
}
