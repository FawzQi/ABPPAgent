import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import type { CustomToolsConfig, ToolCall, ToolResult } from '@shared/types'
import {
  coordinatorChatStructured,
  type CoordinatorConfig,
} from '../local-llm/coordinator-client'
import {
  sanitizeDecodedPath,
  isPlaceholderOrUsageCommand,
  extractResponseBlocks,
  upgradePartialOverwritesToPatches,
  type BlockExtractionResult,
} from './local-decoder'
import { SIMPLE_OUTPUT_FORMAT_HINT } from './base-prompt'

export interface MitmDirectAction {
  tool: 'write_file' | 'delete_file' | 'read_file' | 'list_directory' | 'grep_search' | 'glob' | 'run_command'
  path?: string
  block_id?: string
  content?: string
  command?: string
  query?: string
  pattern?: string
}

export interface MitmTriageResult {
  route: 'local_direct' | 'escalate_webchat' | 'refuse'
  reason: string
  directCalls: ToolCall[]
  directAnswer?: string
  refusalMessage?: string
  neededFiles: string[]
  dependencyChecks: string[]
}

export type MitmTriageFn = (input: {
  userTask: string
  workspaceRoot: string
  workspaceTree: string
  customTools?: CustomToolsConfig
  coordinatorConfig?: CoordinatorConfig
  signal?: AbortSignal
}) => Promise<MitmTriageResult>

interface RawTriageDecision {
  route?: 'local_direct' | 'escalate_webchat' | 'refuse'
  reason?: string
  directActions?: MitmDirectAction[]
  directAnswer?: string
  refusalMessage?: string
  neededFiles?: string[]
  dependencyChecks?: string[]
}

const TRIAGE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    route: { type: 'string', enum: ['local_direct', 'escalate_webchat', 'refuse'] },
    reason: stringSchema(),
    directActions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          tool: {
            type: 'string',
            enum: ['write_file', 'delete_file', 'read_file', 'list_directory', 'grep_search', 'glob', 'run_command'],
          },
          path: { type: 'string' },
          block_id: { type: 'string' },
          content: { type: 'string' },
          command: { type: 'string' },
          query: { type: 'string' },
          pattern: { type: 'string' },
        },
        required: ['tool'],
      },
    },
    directAnswer: stringSchema(),
    refusalMessage: stringSchema(),
    neededFiles: { type: 'array', items: { type: 'string' } },
    dependencyChecks: { type: 'array', items: { type: 'string' } },
  },
  required: ['route', 'reason'],
}

function stringSchema(): Record<string, unknown> {
  return { type: 'string' }
}

export function formatCapabilitiesContext(customTools?: CustomToolsConfig): string {
  const fileMutationEnabled = customTools?.enableFileMutation !== false
  const runCommandEnabled = customTools?.enableRunCommand !== false
  return [
    'Available Capabilities:',
    `- File read/search (read_file, list_directory, grep_search, glob): ENABLED (inside workspace only)`,
    `- File write/patch/delete: ${fileMutationEnabled ? 'ENABLED (inside workspace only)' : 'DISABLED by user settings'}`,
    `- Shell command execution (run_command): ${runCommandEnabled ? 'ENABLED (local machine inside workspace)' : 'DISABLED by user settings'}`,
    '- Impossible / out-of-scope operations (MUST refuse): logging into external user accounts/banking/payments, sending emails/messages on external services, controlling physical hardware/IoT devices not connected via local CLI, modifying files outside the workspace, or performing any action that requires a DISABLED capability.',
  ].join('\n')
}

const TRIAGE_SYSTEM_PROMPT = [
  'You are a fast MITM coordinator sitting between the user, the local workspace, and a heavy Web Chat LLM.',
  'Decide among THREE routes based on the User Request and Available Capabilities:',
  '1) route="local_direct": for LIGHT, self-contained tasks you can handle immediately without Web Chat:',
  '   - Saving/applying code blocks that the user ALREADY pasted inside their request (use write_file with path + block_id referencing [BLOCK_n])',
  '   - Creating a very small, simple file (<= 30 lines, e.g. a config/JSON/hello-world/README snippet) directly via write_file with path + content',
  '   - Deleting a specific file (delete_file), or listing/reading/searching workspace files (read_file, list_directory, grep_search, glob)',
  '   - Running a single explicitly requested CLI command (e.g. git status, npm test, python3 --version)',
  '   - Answering a simple conceptual/status question directly with no workspace edits needed (put the concise answer in "directAnswer" and leave directActions empty)',
  '2) route="escalate_webchat": for HEAVY coding tasks — designing applications, writing non-trivial code from scratch, multi-file edits, debugging, or refactoring.',
  '   - In "neededFiles", list up to 5 existing workspace files from the Project Tree whose contents the Web Chat LLM needs to see.',
  '   - In "dependencyChecks", optionally list up to 3 safe read-only version checks (e.g. "python3 --version", "ffmpeg -version", "node -v") if relevant to the task.',
  '3) route="refuse": when the task is IMPOSSIBLE given Available Capabilities (e.g. requires a DISABLED tool like file mutation or run_command, accesses outside the workspace, logs into external accounts/payments/emails, or controls physical hardware).',
  '   - Put a clear, polite explanation of what cannot be done and why in "refusalMessage" (in the same language as the user).',
].join('\n')

const SAFE_READONLY_DEP_RE =
  /^(?:(?:node|npm|npx|pnpm|yarn|bun|python3?|pip3?|ffmpeg|ffprobe|yt-dlp|git|go|rustc|cargo|java|javac|gcc|g\+\+|docker|sqlite3)\s+(?:-v|--version|-version|version|list)|which\s+[a-zA-Z0-9._-]+|command\s+-v\s+[a-zA-Z0-9._-]+)$/i

export function isSafeReadOnlyDepCommand(cmd: string): boolean {
  const trimmed = cmd.trim()
  if (!trimmed || trimmed.length > 80) return false
  if (/[;&|`$><\r\n]/.test(trimmed)) return false
  return SAFE_READONLY_DEP_RE.test(trimmed)
}

export function materializeDirectCalls(
  actions: MitmDirectAction[] | undefined,
  userExtraction?: BlockExtractionResult,
  customTools?: CustomToolsConfig,
): ToolCall[] {
  if (!Array.isArray(actions) || actions.length === 0) return []
  const allowMutation = customTools?.enableFileMutation !== false
  const allowRun = customTools?.enableRunCommand !== false
  const calls: ToolCall[] = []
  let seq = 1
  const makeId = () => `mitm_${Date.now()}_${seq++}`

  for (const action of actions.slice(0, 6)) {
    if (!action || typeof action !== 'object') continue
    const filePath = sanitizeDecodedPath(action.path)
    const normalizedBlockId = action.block_id
      ? action.block_id.trim().toUpperCase().replace(/^BLOCK(\d+)$/, 'BLOCK_$1')
      : ''
    const block = normalizedBlockId ? userExtraction?.blocks.get(normalizedBlockId) : undefined

    switch (action.tool) {
      case 'write_file': {
        if (!allowMutation || !filePath) break
        const inlineContent =
          typeof action.content === 'string' && action.content.trim().length > 0 && action.content.length <= 2_500
            ? action.content
            : undefined
        const codeContent = block ? block.content : inlineContent
        if (codeContent !== undefined) {
          calls.push({
            id: makeId(),
            name: 'write_file',
            arguments: { TargetFile: filePath, CodeContent: codeContent, Overwrite: true },
          })
        }
        break
      }
      case 'delete_file':
        if (allowMutation && filePath) {
          calls.push({ id: makeId(), name: 'delete_file', arguments: { TargetFile: filePath } })
        }
        break
      case 'read_file':
        if (filePath) {
          calls.push({ id: makeId(), name: 'read_file', arguments: { AbsolutePath: filePath } })
        }
        break
      case 'list_directory':
        calls.push({ id: makeId(), name: 'list_directory', arguments: { DirectoryPath: filePath || '.' } })
        break
      case 'grep_search':
        if (action.query?.trim()) {
          const args: Record<string, unknown> = { Query: action.query.trim() }
          if (filePath) args.Path = filePath
          calls.push({ id: makeId(), name: 'grep_search', arguments: args })
        }
        break
      case 'glob':
        if (action.pattern?.trim()) {
          const args: Record<string, unknown> = { Pattern: action.pattern.trim() }
          if (filePath) args.DirectoryPath = filePath
          calls.push({ id: makeId(), name: 'glob', arguments: args })
        }
        break
      case 'run_command':
        if (allowRun && action.command?.trim() && !isPlaceholderOrUsageCommand(action.command)) {
          calls.push({ id: makeId(), name: 'run_command', arguments: { CommandLine: action.command.trim() } })
        }
        break
    }
  }

  return calls
}

export const triageUserTask: MitmTriageFn = async ({
  userTask,
  workspaceRoot,
  workspaceTree,
  customTools,
  coordinatorConfig,
  signal,
}) => {
  const userExtraction = extractResponseBlocks(userTask)
  const userContent = [
    `Workspace: ${workspaceRoot}`,
    `OS: ${process.platform}`,
    formatCapabilitiesContext(customTools),
    '',
    'Project Tree:',
    '```',
    workspaceTree || '(empty directory)',
    '```',
    '',
    `User Request:\n${userExtraction.skeleton}`,
  ].join('\n')

  const res = await coordinatorChatStructured<RawTriageDecision>({
    messages: [
      { role: 'system', content: TRIAGE_SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
    schema: TRIAGE_SCHEMA,
    config: coordinatorConfig,
    signal,
  })

  if (!res.ok || !res.data) {
    return {
      route: 'escalate_webchat',
      reason: res.error || 'Triage unavailable; defaulting to Web Chat.',
      directCalls: [],
      neededFiles: [],
      dependencyChecks: [],
    }
  }

  if (res.data.route === 'refuse') {
    const reason = (res.data.reason || '').trim() || 'Task is outside available agent capabilities.'
    const refusalMessage = (res.data.refusalMessage || '').trim() || reason
    return {
      route: 'refuse',
      reason,
      refusalMessage,
      directCalls: [],
      neededFiles: [],
      dependencyChecks: [],
    }
  }

  let directCalls = materializeDirectCalls(res.data.directActions, userExtraction, customTools)
  if (directCalls.some((c) => c.name === 'write_file')) {
    const upgraded = await upgradePartialOverwritesToPatches(
      { cleanContent: '', toolCalls: directCalls, finished: false },
      userTask,
      { workspaceRoot, ollamaConfig: coordinatorConfig?.ollama, signal },
    )
    directCalls = upgraded.toolCalls
  }
  const directAnswer = (res.data.directAnswer || '').trim()
  const route =
    res.data.route === 'local_direct' && (directCalls.length > 0 || directAnswer.length > 0)
      ? 'local_direct'
      : 'escalate_webchat'

  const neededFiles = (res.data.neededFiles ?? [])
    .map((p) => sanitizeDecodedPath(p))
    .filter(Boolean)
    .slice(0, 5)

  const dependencyChecks = (res.data.dependencyChecks ?? [])
    .map((c) => (typeof c === 'string' ? c.trim() : ''))
    .filter((c) => isSafeReadOnlyDepCommand(c))
    .slice(0, 3)

  return {
    route,
    reason: (res.data.reason || '').trim() || (route === 'local_direct' ? 'Light local task.' : 'Requires Web Chat LLM.'),
    directCalls: route === 'local_direct' ? directCalls : [],
    ...(route === 'local_direct' && directAnswer ? { directAnswer } : {}),
    neededFiles,
    dependencyChecks,
  }
}

export function runReadOnlyDependencyChecks(
  commands: string[],
  workspaceRoot: string,
): Array<{ command: string; output: string }> {
  const results: Array<{ command: string; output: string }> = []
  for (const cmd of commands) {
    if (!isSafeReadOnlyDepCommand(cmd)) continue
    const parts = cmd.trim().split(/\s+/)
    const bin = parts[0]
    const args = parts.slice(1)
    try {
      const out = execFileSync(bin, args, {
        cwd: workspaceRoot,
        encoding: 'utf8',
        timeout: 4_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim()
      results.push({ command: cmd, output: out.split('\n').slice(0, 3).join('\n') || '(ok)' })
    } catch (err: any) {
      const msg = (err?.stderr || err?.stdout || err?.message || 'not installed').toString().trim()
      results.push({ command: cmd, output: `unavailable (${msg.split('\n')[0].slice(0, 120)})` })
    }
  }
  return results
}

const MAX_CONTEXT_FILE_CHARS = 6_000
const MAX_TOTAL_CONTEXT_CHARS = 18_000

export function assembleEscalationPrompt(input: {
  userTask: string
  workspaceRoot: string
  workspaceTree: string
  filePaths?: string[]
  dependencyOutputs?: Array<{ command: string; output: string }>
}): string {
  const sections: string[] = [
    `Workspace: ${input.workspaceRoot}`,
    '',
    'Project Tree:',
    '```',
    input.workspaceTree || '(empty directory)',
    '```',
  ]

  if (input.dependencyOutputs && input.dependencyOutputs.length > 0) {
    const depLines = input.dependencyOutputs.map((d) => `- \`${d.command}\`: ${d.output}`)
    sections.push('', 'System Environment:', ...depLines)
  }

  const seen = new Set<string>()
  let usedChars = 0
  const fileBlocks: string[] = []

  for (const relOrAbs of input.filePaths ?? []) {
    if (usedChars >= MAX_TOTAL_CONTEXT_CHARS) break
    const abs = path.isAbsolute(relOrAbs)
      ? path.normalize(relOrAbs)
      : path.resolve(input.workspaceRoot, relOrAbs)
    if (!abs.startsWith(path.resolve(input.workspaceRoot))) continue
    if (seen.has(abs)) continue
    seen.add(abs)

    try {
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue
      const content = fs.readFileSync(abs, 'utf8')
      const remaining = Math.min(MAX_CONTEXT_FILE_CHARS, MAX_TOTAL_CONTEXT_CHARS - usedChars)
      const clipped =
        content.length > remaining
          ? `${content.slice(0, remaining)}\n... [truncated ${content.length - remaining} chars]`
          : content
      usedChars += clipped.length
      const displayPath = path.relative(input.workspaceRoot, abs) || path.basename(abs)
      const ext = path.extname(abs).replace(/^\./, '')
      fileBlocks.push(`File: \`${displayPath}\`\n\`\`\`${ext}\n${clipped}\n\`\`\``)
    } catch {
      // Skip unreadable files
    }
  }

  if (fileBlocks.length > 0) {
    sections.push('', 'Relevant Files:', ...fileBlocks)
  }

  sections.push('', SIMPLE_OUTPUT_FORMAT_HINT, '', input.userTask)
  return sections.join('\n')
}

export interface FileIntegrityResult {
  ok: boolean
  filePath: string
  issue?: string
}

export function checkFileIntegrity(filePath: string): FileIntegrityResult {
  try {
    if (!fs.existsSync(filePath)) {
      return { ok: false, filePath, issue: 'File does not exist after write/patch.' }
    }
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return { ok: true, filePath }
    const content = fs.readFileSync(filePath, 'utf8')
    if (content.trim().length === 0) {
      return { ok: false, filePath, issue: 'File is empty (0 bytes of content).' }
    }

    const ext = path.extname(filePath).toLowerCase()
    if (ext === '.json') {
      try {
        JSON.parse(content)
      } catch (err: any) {
        return { ok: false, filePath, issue: `Invalid JSON: ${err?.message || String(err)}` }
      }
    } else if (ext === '.html' || ext === '.htm') {
      if (/<!doctype\s+html|<html[\s>]/i.test(content) && !/<\/html>/i.test(content) && !/<\/body>/i.test(content)) {
        return { ok: false, filePath, issue: 'HTML document appears truncated (missing closing </body> or </html>).' }
      }
    } else if (ext === '.py') {
      try {
        execFileSync('python3', ['-m', 'py_compile', filePath], {
          timeout: 5_000,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (err: any) {
        if (err?.code !== 'ENOENT') {
          const detail = (err?.stderr || err?.message || 'Python syntax error').toString().trim()
          return { ok: false, filePath, issue: `Python syntax check failed: ${detail.slice(0, 400)}` }
        }
      }
    } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
      try {
        execFileSync('node', ['--check', filePath], {
          timeout: 5_000,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (err: any) {
        if (err?.code !== 'ENOENT') {
          const detail = (err?.stderr || err?.message || 'JavaScript syntax error').toString().trim()
          return { ok: false, filePath, issue: `JavaScript syntax check failed: ${detail.slice(0, 400)}` }
        }
      }
    }

    return { ok: true, filePath }
  } catch (err: any) {
    return { ok: false, filePath, issue: `Unable to verify file: ${err?.message || String(err)}` }
  }
}

export function buildErrorFollowUpPrompt(input: {
  workspaceRoot: string
  integrityIssues?: FileIntegrityResult[]
  failedResults?: ToolResult[]
}): string {
  const parts: string[] = ['Ada masalah saat menerapkan atau memverifikasi perubahan di workspace:']

  for (const issue of input.integrityIssues ?? []) {
    if (issue.ok) continue
    const rel = path.relative(input.workspaceRoot, issue.filePath) || issue.filePath
    parts.push(`\n- **File bermasalah (\`${rel}\`)**: ${issue.issue}`)
    try {
      if (fs.existsSync(issue.filePath)) {
        const snippet = fs.readFileSync(issue.filePath, 'utf8').slice(0, 2_000)
        if (snippet.trim()) {
          parts.push(`\`\`\`\n${snippet}\n\`\`\``)
        }
      }
    } catch {}
  }

  for (const res of input.failedResults ?? []) {
    if (!res.isError) continue
    const out = (res.output || '').trim().slice(0, 2_000)
    parts.push(`\n- **Tool \`${res.name}\` gagal**:\n\`\`\`\n${out}\n\`\`\``)
  }

  parts.push('\nTolong perbaiki error di atas dengan memberikan perubahan yang tepat.')
  return parts.join('\n')
}
