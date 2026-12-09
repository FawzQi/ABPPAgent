export type WebChatTargetId = 'deepseek' | 'qwen' | 'glm' | 'chatgpt' | 'gemini'

/** Coordinate-click roles saved per web-chat profile. */
export type ClickRole = 'input' | 'send' | 'copy' | 'stop' | 'continue'

export interface ClickTarget {
  /** Window-content coordinates captured inside the web chat window. */
  x: number
  y: number
  updatedAt: number
}

export type ClickTargetMap = Partial<Record<WebChatTargetId, Partial<Record<ClickRole, ClickTarget>>>>

export type WebChatStatus = 'idle' | 'working' | 'paused' | 'error' | 'disconnected'

export interface WebChatDockBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface WebChatDockSyncPayload {
  visible: boolean
  targetId?: WebChatTargetId | null
  bounds?: WebChatDockBounds | null
}

export interface WebChatTargetInfo {
  id: WebChatTargetId
  label: string
  url: string
  status?: WebChatStatus
  statusDetails?: string
  lastActive?: number
  isReady?: boolean
}

export interface WebChatSendResult {
  ok: boolean
  text?: string
  error?: string
  wasStopped?: boolean
  continueClickCount?: number
  diagnostic?: 'partial' | 'empty' | 'transport'
  /** The send cannot proceed without a human (login, captcha, paused generation). */
  needsIntervention?: boolean
  interventionType?: InterventionType
}

export interface WebChatResponsePushedPayload {
  target: WebChatTargetId
  text: string
  isDirectPush?: boolean
}

export type ToolApprovalStatus = 'auto_approved' | 'pending' | 'approved' | 'rejected'

export type InterventionType =
  | 'continue_needed'
  | 'server_busy'
  | 'generation_stalled'
  | 'login_required'

export interface InterventionRequest {
  id: string
  targetId: WebChatTargetId
  type: InterventionType
  title: string
  message: string
  timestamp: number
  sessionId?: string
}

export interface ToolCall {
  id: string
  name: string
  arguments: Record<string, any>
  rawXml?: string
}

export interface ToolResult {
  toolCallId: string
  name: string
  output: string
  isError?: boolean
  diffPreview?: string
  exitCode?: number
  /** Machine-readable error category, e.g. `invalid_args` or `sensitive_path`. */
  errorCode?: string
  /** True when the output was clipped to a budget. */
  truncated?: boolean
  /** Actionable next step for the model. */
  hint?: string
  /** Tools that are valid next actions after this result. */
  nextAllowed?: string[]
}

export interface ThinkingBlock {
  content: string
  durationMs?: number
  isStreaming?: boolean
}

export interface DiffInfo {
  filePath: string
  oldContent: string
  newContent: string
  additions: number
  deletions: number
}

// Git Types
export type GitFileStatusCode = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'typechange' | 'conflicted'

export interface GitFileChange {
  path: string
  status: GitFileStatusCode
  oldPath?: string
}

export interface GitStatus {
  branch: string | null
  ahead: number
  behind: number
  staged: GitFileChange[]
  unstaged: GitFileChange[]
  untracked: string[]
  conflicted: GitFileChange[]
}

export interface GitDiffContent {
  original: string
  modified: string
  exists: boolean
}

export interface GitCommitResult {
  commitHash: string
  summary: string
}

// Custom Tools Configuration
export interface CustomToolsConfig {
  enableGitnexus: boolean
  enableGrep: boolean
  enableFullFile: boolean
  enableRunCommand: boolean
  enableFileMutation: boolean
  enablePostWriteCheck?: boolean
  enableSkills?: boolean
}

export const DEFAULT_CUSTOM_TOOLS_CONFIG: CustomToolsConfig = {
  enableGitnexus: true,
  enableGrep: true,
  enableFullFile: true,
  enableRunCommand: true,
  enableFileMutation: true,
  enableSkills: true,
}

export interface TimelineItem {
  id: string
  sessionId: string
  role: 'user' | 'assistant' | 'tool'
  content?: string
  thinking?: ThinkingBlock
  isFinish?: boolean
  /** Raw provider text retained when a turn failed to parse (diagnostics). */
  rawResponse?: string
  verification?: {
    status: 'passed' | 'failed' | 'not_run'
    summary: string
    /** Bounded diff/status produced just before finish. */
    selfReview?: string
  }
  toolCall?: {
    id: string
    name: string
    args: Record<string, any>
    status: ToolApprovalStatus
    result?: ToolResult
    terminalStream?: string
    diff?: DiffInfo
  }
  userInputRequest?: {
    question: string
    options?: string[]
  }
  timestamp: number
}

export interface AgentDelaysConfig {
  cooldownTimerMs?: number // Minimum timer after receiving LLM response before sending next prompt (default: 3000)
  cooldownRandomDelayMinMs?: number // Minimum random delay added to cooldown (default: 0)
  cooldownRandomDelayMaxMs?: number // Maximum random delay added to cooldown (default: 1000)
  sendDelayMs?: number // Delay after typing into input before clicking send (default: 1000)
  sendRandomDelayMinMs?: number // Minimum random delay added to send delay (default: 50)
  sendRandomDelayMaxMs?: number // Maximum random delay added to send delay (default: 150)
  toolExecutionDelayMs?: number // Delay between sequential tool executions (default: 150)
  sendPromptDelayMs?: number // Backward compatibility alias
  interactionDelayMs?: number // Backward compatibility alias
}

export const DEFAULT_AGENT_DELAYS_CONFIG: AgentDelaysConfig = {
  cooldownTimerMs: 3000,
  cooldownRandomDelayMinMs: 0,
  cooldownRandomDelayMaxMs: 1000,
  sendDelayMs: 1000,
  sendRandomDelayMinMs: 50,
  sendRandomDelayMaxMs: 150,
  toolExecutionDelayMs: 150,
  sendPromptDelayMs: 3000,
  interactionDelayMs: 1000,
}

export interface Session {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  targetId: WebChatTargetId
  workspacePath: string
  autoApprove: boolean
  status: 'idle' | 'running' | 'paused' | 'error'
  customTools?: CustomToolsConfig
  delays?: AgentDelaysConfig
  /** Ordered providers to try when the active one reports a transport failure. */
  fallbackTargets?: WebChatTargetId[]
}

export interface RunTodo {
  text: string
  status: 'pending' | 'in_progress' | 'done'
}

/**
 * Durable, model-independent run state. The web chat page is the model's
 * context; this is *our* authoritative state and survives restarts.
 */
export interface RunState {
  sessionId: string
  task: string
  todo: RunTodo[]
  facts: string[]
  filesRead: { path: string; sha?: string }[]
  filesModified: string[]
  commands: { command: string; exitCode?: number }[]
  openErrors: string[]
  nextStep: string
  turn: number
  status: 'idle' | 'running' | 'paused' | 'done'
  updatedAt: number
}

export interface WorkspaceFileChange {
  path: string
  status: 'modified' | 'added' | 'deleted'
  additions: number
  deletions: number
  oldContent?: string
  newContent?: string
}

export type ChatProviderId =
  | 'deepseek'
  | 'groq'
  | 'openai'
  | 'openrouter'
  | 'google'

export type AiProviderId = ChatProviderId | 'typesafe'

export type SuggestMethod = 'gitnexus-bm25' | 'hyde-gitnexus-bm25-jev'

export interface AiProviderInfo {
  id: AiProviderId
  label: string
  keyUrl: string
  models: string[]
}

export type AgentActivityPhase =
  | 'idle'
  | 'triaging'
  | 'selecting_files'
  | 'building_prompt'
  | 'waiting_webchat'
  | 'decoding_response'
  | 'executing_tools'
  | 'verifying_result'
  | 'deciding_next'

export interface AgentActivityStatus {
  sessionId: string
  status: Session['status']
  phase: AgentActivityPhase
  label: string
  detail?: string
  updatedAt: number
}

export interface FileSuggestionSettings {
  enabled: boolean
  alwaysAskWebChat?: boolean
  method: SuggestMethod
  provider: AiProviderId
  modelByProvider: Partial<Record<AiProviderId, string>>
  hasApiKey: Partial<Record<AiProviderId, boolean>>
  enableHyde: boolean
  hydeProvider: ChatProviderId
  hydeModel: string
}

export interface FileSuggestionSettingsSaveRequest {
  enabled?: boolean
  alwaysAskWebChat?: boolean
  method?: SuggestMethod
  provider?: AiProviderId
  model?: { provider: AiProviderId; model: string }
  apiKey?: { provider: AiProviderId; key: string }
  enableHyde?: boolean
  hydeProvider?: ChatProviderId
  hydeModel?: string
}

export const DEFAULT_FILE_SUGGESTION_SETTINGS: FileSuggestionSettings = {
  enabled: true,
  alwaysAskWebChat: false,
  method: 'gitnexus-bm25',
  provider: 'deepseek',
  modelByProvider: {
    deepseek: 'deepseek-flash',
    groq: 'llama-3.3-70b-versatile',
    openai: 'gpt-4o-mini',
    openrouter: 'z-ai/glm-5.2:free',
    google: 'gemini-2.0-flash',
    typesafe: 'jev-latest',
  },
  hasApiKey: {},
  enableHyde: true,
  hydeProvider: 'deepseek',
  hydeModel: 'deepseek-flash',
}

export type PromptKey = 'basePrompt' | 'perTurnSuffix' | 'recoveryPrompt'

export interface PromptItemInfo {
  current: string
  defaultPrompt: string
  isCustom: boolean
}

export type AllPromptsInfo = Record<PromptKey, PromptItemInfo>

export interface BasePromptInfo {
  current: string
  defaultPrompt: string
  isCustom: boolean
}

export type SkillScope = 'workspace' | 'claude-global' | 'app-global' | 'claude-plugin'

export interface AgentSkill {
  id: string
  name: string
  description: string
  path: string
  dirPath: string
  scope: SkillScope
  enabled: boolean
  hasScripts: boolean
  content?: string
}

export interface SkillInstallRequest {
  sourceType: 'git' | 'local-folder' | 'create'
  gitUrl?: string
  localPath?: string
  name?: string
  description?: string
  content?: string
  targetScope: 'app-global' | 'workspace'
}

export interface AgentApi {
  // Session management
  getSessions: () => Promise<Session[]>
  createSession: (targetId: WebChatTargetId, workspacePath: string, title?: string) => Promise<Session>
  selectSession: (sessionId: string) => Promise<{ session: Session; timeline: TimelineItem[] }>
  deleteSession: (sessionId: string) => Promise<boolean>
  updateSessionSettings: (sessionId: string, updates: Partial<Session>) => Promise<Session>

  // Targets & Web Chat
  getTargets: () => Promise<WebChatTargetInfo[]>
  openTargetWindow: (targetId: WebChatTargetId) => Promise<boolean>
  setTargetActive: (targetId: WebChatTargetId) => Promise<boolean>

  // Agent execution
  sendUserMessage: (
    sessionId: string,
    text: string,
    options?: { queue?: boolean; interrupt?: boolean },
  ) => Promise<void>
  scrapeWebChatResponse: (sessionId: string) => Promise<WebChatSendResult>

  // Coordinate click targets (per web-chat profile)
  getClickTargets: (targetId: WebChatTargetId) => Promise<Partial<Record<ClickRole, ClickTarget>>>
  pickClickTarget: (targetId: WebChatTargetId, role: ClickRole) => Promise<ClickTarget | null>
  setClickTarget: (targetId: WebChatTargetId, role: ClickRole, x: number, y: number) => Promise<ClickTarget>
  clearClickTarget: (targetId: WebChatTargetId, role: ClickRole) => Promise<void>
  approveToolCall: (sessionId: string, toolCallId: string) => Promise<void>
  rejectToolCall: (sessionId: string, toolCallId: string, reason?: string) => Promise<void>
  respondToUserInput: (sessionId: string, response: string) => Promise<void>
  abortAgent: (sessionId: string) => Promise<void>
  retryLastTurn: (sessionId: string) => Promise<boolean>
  rollbackTurn: (sessionId: string, turnIndex: number) => Promise<boolean>
  rollbackLastTurn: (sessionId: string) => Promise<boolean>
  getRunLog: (sessionId: string) => Promise<string>

  // Workspace
  selectWorkspaceFolder: () => Promise<string | null>
  getWorkspaceTree: (dirPath?: string) => Promise<{ path: string; name: string; isDir: boolean }[]>
  getFileContent: (filePath: string) => Promise<string>
  getModifiedFiles: (sessionId: string) => Promise<WorkspaceFileChange[]>

  // Git & Source Control
  gitGetStatus: (projectRoot: string) => Promise<GitStatus | null>
  gitStageFile: (projectRoot: string, relativePath: string) => Promise<void>
  gitStageAll: (projectRoot: string) => Promise<void>
  gitUnstageFile: (projectRoot: string, relativePath: string) => Promise<void>
  gitDiscardFile: (projectRoot: string, relativePath: string) => Promise<void>
  gitDiscardAll: (projectRoot: string) => Promise<void>
  gitCommit: (projectRoot: string, message: string) => Promise<GitCommitResult>
  gitDiff: (projectRoot: string, relativePath: string, staged: boolean) => Promise<GitDiffContent>
  gitInit: (projectRoot: string) => Promise<{ created: boolean }>

  // Custom Tools Settings
  updateCustomTools: (sessionId: string, config: CustomToolsConfig) => Promise<CustomToolsConfig>
  getCustomTools: (sessionId: string) => Promise<CustomToolsConfig>

  // Coordinator AI Settings
  getFileSuggestionSettings: () => Promise<FileSuggestionSettings>
  saveFileSuggestionSettings: (updates: FileSuggestionSettingsSaveRequest) => Promise<FileSuggestionSettings>

  // Prompt Settings
  getPrompts: () => Promise<AllPromptsInfo>
  savePrompt: (key: PromptKey, prompt: string) => Promise<AllPromptsInfo>
  resetPrompt: (key: PromptKey) => Promise<AllPromptsInfo>
  resetAllPrompts: () => Promise<AllPromptsInfo>

  // Base Prompt Settings (backward compatibility)
  getBasePrompt: () => Promise<BasePromptInfo>
  saveBasePrompt: (prompt: string) => Promise<BasePromptInfo>
  resetBasePrompt: () => Promise<BasePromptInfo>

  // Skills Management
  getSkills: (workspacePath?: string) => Promise<AgentSkill[]>
  getSkillContent: (skillId: string, workspacePath?: string) => Promise<string>
  toggleSkill: (skillId: string, enabled: boolean, workspacePath?: string) => Promise<AgentSkill[]>
  toggleAllSkills: (enabled: boolean, workspacePath?: string) => Promise<AgentSkill[]>
  installSkill: (req: SkillInstallRequest, workspacePath?: string) => Promise<AgentSkill>
  deleteSkill: (skillId: string, workspacePath?: string) => Promise<boolean>
  openSkillsFolder: (scope: SkillScope, workspacePath?: string) => Promise<boolean>
  pickLocalSkillDirectory: () => Promise<string | null>

  // Interventions
  dismissIntervention: (id: string) => Promise<boolean>

  // Docked Web Chat View
  syncWebChatDock: (payload: WebChatDockSyncPayload) => Promise<void>

  // Events / Listeners
  onTimelineUpdate: (callback: (item: TimelineItem) => void) => () => void
  onSessionUpdate: (callback: (session: Session) => void) => () => void
  onTargetStatusUpdate: (callback: (info: WebChatTargetInfo) => void) => () => void
  onTerminalChunk: (callback: (data: { toolCallId: string; chunk: string }) => void) => () => void
  onAgentStatusChange: (callback: (data: AgentActivityStatus) => void) => () => void
  onInterventionNeeded: (callback: (request: InterventionRequest) => void) => () => void
  onWebChatDockReveal: (callback: (targetId: WebChatTargetId) => void) => () => void
}

declare global {
  interface Window {
    agentApi: AgentApi
  }
}
