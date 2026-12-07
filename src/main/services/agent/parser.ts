import type { ThinkingBlock, ToolCall, ToolResult } from '@shared/types'
import { TOOL_REGISTRY } from '../tools/registry'
import { parseMarkdownProtocolResponse, isMarkdownProtocol } from './markdown-protocol-parser'

export type DiagnosticType =
  | 'SYNTAX_ERROR'
  | 'MISSING_REQUIRED_PARAM'
  | 'UNKNOWN_TOOL'
  | 'TRUNCATED_JSON'
  | 'CONVERSATIONAL_PROSE'
  | 'DOUBT_OR_HELPLESSNESS'

export interface ToolCallDiagnostic {
  type: DiagnosticType
  message: string
  suggestion?: string
  details?: string
  snippet?: string
  toolName?: string
  missingParams?: string[]
  correctionExample?: string
}

export interface ParsedAssistantResponse {
  cleanContent: string
  thinking?: ThinkingBlock
  toolCalls: ToolCall[]
  /** Calls that were recognized but are missing required arguments. Never execute these. */
  invalidToolCalls?: { id: string; name: string; arguments: Record<string, any>; error: string }[]
  /** Model sent {"tool_call_name":"finish"}: task is complete, `cleanContent` holds the summary. */
  finished?: boolean
  /** JSON envelope was found but invalid; message is meant for the recovery prompt. */
  formatError?: string
  /** Detailed structural diagnostic for surgical recovery reprompts. */
  diagnostic?: ToolCallDiagnostic
  /** True when a tool call came from a salvaged/truncated envelope. */
  salvaged?: boolean
  /** True when the raw text appears to end mid-envelope (no balanced close). */
  truncated?: boolean
  /** Optional model-supplied reason why verification could not run. */
  verificationJustification?: string
}

export const TOOL_NAME_ALIASES: Record<string, string> = {
  // Command execution
  execute_command: 'run_command',
  execute: 'run_command',
  run: 'run_command',
  bash: 'run_command',
  sh: 'run_command',
  cmd: 'run_command',
  terminal: 'run_command',
  exec: 'run_command',
  shell: 'run_command',

  // Read file
  view_file: 'read_file',
  cat: 'read_file',
  get_file: 'read_file',
  read: 'read_file',
  open_file: 'read_file',

  // Whole file read
  read_entire_file: 'read_file_full',
  full_file_read: 'read_file_full',
  read_all: 'read_file_full',
  read_full_file: 'read_file_full',

  // Write file
  create_file: 'write_file',
  save_file: 'write_file',
  make_file: 'write_file',
  new_file: 'write_file',
  overwrite_file: 'write_file',

  // Replace file content
  str_replace_editor: 'replace_file_content',
  str_replace: 'replace_file_content',
  strreplace: 'replace_file_content',
  edit_file: 'replace_file_content',
  patch_file: 'replace_file_content',
  update_file: 'replace_file_content',
  modify_file: 'replace_file_content',
  replace_content: 'replace_file_content',
  replace_lines: 'replace_file_content',

  // Multi-hunk patching
  patch: 'apply_patch',
  apply_patches: 'apply_patch',
  multi_patch: 'apply_patch',
  edit_multiple: 'multi_edit',
  bulk_edit: 'multi_edit',
  batch_edit: 'multi_edit',

  // File operations
  rename_file: 'move_file',
  move: 'move_file',
  remove_file: 'delete_file',
  delete: 'delete_file',
  unlink: 'delete_file',

  // File discovery
  find_files: 'glob',
  file_glob: 'glob',
  glob_search: 'glob',
  list_glob: 'glob',

  // Git
  git: 'git_status',
  status: 'git_status',
  diff: 'git_diff',
  git_show_diff: 'git_diff',
  commit: 'git_commit',
  git_commit_changes: 'git_commit',

  // Background processes
  run_process: 'start_process',
  start_server: 'start_process',
  process_output: 'read_process',
  read_server: 'read_process',
  stop_process: 'kill_process',
  kill_server: 'kill_process',

  // Planning
  todo: 'todo_write',
  todos: 'todo_write',
  update_todos: 'todo_write',
  plan: 'todo_write',
  write_todos: 'todo_write',

  // List directory
  ls: 'list_directory',
  dir: 'list_directory',
  list_files: 'list_directory',
  browse_directory: 'list_directory',
  explore_directory: 'list_directory',

  // Search
  grep: 'grep_search',
  search_code: 'grep_search',
  code_search: 'grep_search',
  find_in_files: 'grep_search',

  // GitNexus
  query_gitnexus: 'gitnexus_query',
  gitnexus: 'gitnexus_query',
  gitnexus_search: 'gitnexus_query',

  // Skills
  skill: 'read_skill',
  load_skill: 'read_skill',
  use_skill: 'read_skill',

  // Capabilities & Introspection
  check_capabilities: 'check_capabilities',
  list_tools: 'check_capabilities',
  check_tools: 'check_capabilities',
  list_skills: 'check_capabilities',
  check_skills: 'check_capabilities',
  get_capabilities: 'check_capabilities',
  capabilities: 'check_capabilities',
  check_capability: 'check_capabilities',
  inspect_capabilities: 'check_capabilities',

  // Finish
  done: 'finish',
  completed: 'finish',
  complete: 'finish',
  end: 'finish',
  exit: 'finish',
}

export function normalizeToolName(name: string): string {
  const clean = name.trim().toLowerCase().replace(/[-]/g, '_')
  return TOOL_NAME_ALIASES[clean] || clean
}

export function normalizeParameterKeys(toolName: string, args: Record<string, any>): Record<string, any> {
  const normalized: Record<string, any> = { ...args }

  const getAny = (...keys: string[]) => {
    for (const k of keys) {
      if (normalized[k] !== undefined) return normalized[k]
    }
    return undefined
  }

  const deleteAny = (...keys: string[]) => {
    for (const k of keys) delete normalized[k]
  }

  switch (toolName) {
    case 'run_command': {
      const cmd = getAny('CommandLine', 'command', 'cmd', 'command_line', 'script', 'exec')
      if (cmd !== undefined) {
        normalized.CommandLine = String(cmd)
        deleteAny('command', 'cmd', 'command_line', 'script', 'exec')
      }
      const cwd = getAny('Cwd', 'cwd', 'working_dir', 'working_directory', 'directory')
      if (cwd !== undefined) {
        normalized.Cwd = String(cwd)
        deleteAny('cwd', 'working_dir', 'working_directory', 'directory')
      }
      break
    }
    case 'read_file':
    case 'read_file_full':
    case 'copy_file_to_chat': {
      const p = getAny('AbsolutePath', 'path', 'file', 'filepath', 'file_path', 'target_file', 'filename', 'TargetFile')
      if (p !== undefined) {
        normalized.AbsolutePath = String(p)
        deleteAny('path', 'file', 'filepath', 'file_path', 'target_file', 'filename', 'TargetFile')
      }
      const start = getAny('StartLine', 'start_line', 'start', 'from')
      if (start !== undefined && toolName === 'read_file') {
        normalized.StartLine = typeof start === 'number' ? start : parseInt(String(start), 10)
        deleteAny('start_line', 'start', 'from')
      }
      const end = getAny('EndLine', 'end_line', 'end', 'to')
      if (end !== undefined && toolName === 'read_file') {
        normalized.EndLine = typeof end === 'number' ? end : parseInt(String(end), 10)
        deleteAny('end_line', 'end', 'to')
      }
      const offset = getAny('Offset', 'offset')
      if (offset !== undefined && toolName === 'read_file') {
        normalized.StartLine = typeof offset === 'number' ? offset + 1 : parseInt(String(offset), 10) + 1
        deleteAny('offset')
      }
      const limit = getAny('Limit', 'limit', 'count', 'lines')
      if (limit !== undefined && toolName === 'read_file') {
        const startLine = Number(normalized.StartLine) || 1
        const parsedLimit = typeof limit === 'number' ? limit : parseInt(String(limit), 10)
        if (Number.isFinite(parsedLimit) && parsedLimit > 0) normalized.EndLine = startLine + parsedLimit - 1
        deleteAny('limit', 'count', 'lines')
      }
      const outline = getAny('Outline', 'outline', 'symbols', 'symbol_outline')
      if (outline !== undefined && toolName === 'read_file') {
        normalized.Outline = Boolean(outline)
        deleteAny('outline', 'symbols', 'symbol_outline')
      }
      break
    }
    case 'write_file': {
      const p = getAny('TargetFile', 'path', 'file', 'filepath', 'file_path', 'filename', 'AbsolutePath')
      if (p !== undefined) {
        normalized.TargetFile = String(p)
        deleteAny('path', 'file', 'filepath', 'file_path', 'filename', 'AbsolutePath')
      }
      const code = getAny('CodeContent', 'content', 'code', 'text', 'file_content', 'body')
      if (code !== undefined) {
        normalized.CodeContent = String(code)
        deleteAny('content', 'code', 'text', 'file_content', 'body')
      }
      const overwrite = getAny('Overwrite', 'overwrite')
      if (overwrite !== undefined) {
        normalized.Overwrite = Boolean(overwrite)
        deleteAny('overwrite')
      }
      break
    }
    case 'replace_file_content': {
      const p = getAny('TargetFile', 'path', 'file', 'filepath', 'file_path', 'filename', 'AbsolutePath')
      if (p !== undefined) {
        normalized.TargetFile = String(p)
        deleteAny('path', 'file', 'filepath', 'file_path', 'filename', 'AbsolutePath')
      }
      const target = getAny('TargetContent', 'target_content', 'old_content', 'search', 'find', 'old_str', 'target')
      if (target !== undefined) {
        normalized.TargetContent = String(target)
        deleteAny('target_content', 'old_content', 'search', 'find', 'old_str', 'target')
      }
      const repl = getAny('ReplacementContent', 'replacement_content', 'new_content', 'replace', 'new_str', 'replacement')
      if (repl !== undefined) {
        normalized.ReplacementContent = String(repl)
        deleteAny('replacement_content', 'new_content', 'replace', 'new_str', 'replacement')
      }
      const occurrence = getAny('Occurrence', 'occurrence', 'match_index', 'nth')
      if (occurrence !== undefined) {
        normalized.Occurrence = typeof occurrence === 'number' ? occurrence : parseInt(String(occurrence), 10)
        deleteAny('occurrence', 'match_index', 'nth')
      }
      break
    }
    case 'list_directory': {
      const dir = getAny('DirectoryPath', 'path', 'dir', 'directory', 'folder', 'dir_path')
      if (dir !== undefined) {
        normalized.DirectoryPath = String(dir)
        deleteAny('path', 'dir', 'directory', 'folder', 'dir_path')
      }
      const rec = getAny('Recursive', 'recursive')
      if (rec !== undefined) {
        normalized.Recursive = Boolean(rec)
        deleteAny('recursive')
      }
      const depth = getAny('Depth', 'depth', 'max_depth')
      if (depth !== undefined) {
        normalized.Depth = typeof depth === 'number' ? depth : parseInt(String(depth), 10)
        deleteAny('depth', 'max_depth')
      }
      break
    }
    case 'grep_search':
    case 'gitnexus_query': {
      const q = getAny('Query', 'query', 'search', 'term', 'pattern', 'keyword')
      if (q !== undefined) {
        normalized.Query = String(q)
        deleteAny('query', 'search', 'term', 'pattern', 'keyword')
      }
      if (toolName === 'grep_search') {
        const pathArg = getAny('Path', 'path', 'dir', 'subfolder')
        if (pathArg !== undefined) {
          normalized.Path = String(pathArg)
          deleteAny('path', 'dir', 'subfolder')
        }
        const globArg = getAny('Glob', 'glob', 'file_glob', 'include')
        if (globArg !== undefined) {
          normalized.Glob = String(globArg)
          deleteAny('glob', 'file_glob', 'include')
        }
        const ctx = getAny('Context', 'context', 'context_lines')
        if (ctx !== undefined) {
          normalized.Context = typeof ctx === 'number' ? ctx : parseInt(String(ctx), 10)
          deleteAny('context', 'context_lines')
        }
        const max = getAny('MaxResults', 'max_results', 'limit')
        if (max !== undefined) {
          normalized.MaxResults = typeof max === 'number' ? max : parseInt(String(max), 10)
          deleteAny('max_results', 'limit')
        }
      }
      break
    }
    case 'glob': {
      const pattern = getAny('Pattern', 'pattern', 'glob', 'query', 'files')
      if (pattern !== undefined) {
        normalized.Pattern = String(pattern)
        deleteAny('pattern', 'glob', 'query', 'files')
      }
      const p = getAny('Path', 'path', 'dir', 'directory', 'cwd')
      if (p !== undefined) {
        normalized.Path = String(p)
        deleteAny('path', 'dir', 'directory', 'cwd')
      }
      const max = getAny('MaxResults', 'max_results', 'limit')
      if (max !== undefined) {
        normalized.MaxResults = typeof max === 'number' ? max : parseInt(String(max), 10)
        deleteAny('max_results', 'limit')
      }
      break
    }
    case 'apply_patch': {
      const p = getAny('TargetFile', 'path', 'file', 'filepath', 'file_path', 'filename', 'AbsolutePath')
      if (p !== undefined) {
        normalized.TargetFile = String(p)
        deleteAny('path', 'file', 'filepath', 'file_path', 'filename', 'AbsolutePath')
      }
      const edits = getAny('Edits', 'edits', 'edit', 'patches', 'hunks', 'changes')
      if (edits !== undefined) {
        normalized.Edits = Array.isArray(edits) ? edits : [edits]
        deleteAny('edits', 'edit', 'patches', 'hunks', 'changes')
      }
      break
    }
    case 'multi_edit': {
      const edits = getAny('Edits', 'edits', 'edit', 'patches', 'hunks', 'changes')
      if (edits !== undefined) {
        normalized.Edits = Array.isArray(edits) ? edits : [edits]
        deleteAny('edits', 'edit', 'patches', 'hunks', 'changes')
      }
      break
    }
    case 'move_file': {
      const source = getAny('SourcePath', 'sourcepath', 'source', 'from', 'old_path', 'oldpath')
      if (source !== undefined) {
        normalized.SourcePath = String(source)
        deleteAny('sourcepath', 'source', 'from', 'old_path', 'oldpath')
      }
      const target = getAny('TargetPath', 'targetpath', 'target', 'to', 'new_path', 'newpath')
      if (target !== undefined) {
        normalized.TargetPath = String(target)
        deleteAny('targetpath', 'target', 'to', 'new_path', 'newpath')
      }
      break
    }
    case 'delete_file': {
      const p = getAny('TargetFile', 'path', 'file', 'filepath', 'file_path', 'filename', 'AbsolutePath')
      if (p !== undefined) {
        normalized.TargetFile = String(p)
        deleteAny('path', 'file', 'filepath', 'file_path', 'filename', 'AbsolutePath')
      }
      break
    }
    case 'git_status': {
      const cwd = getAny('Cwd', 'cwd', 'path', 'dir', 'directory')
      if (cwd !== undefined) {
        normalized.Cwd = String(cwd)
        deleteAny('cwd', 'path', 'dir', 'directory')
      }
      break
    }
    case 'git_diff': {
      const p = getAny('Path', 'path', 'file', 'filepath', 'target')
      if (p !== undefined) {
        normalized.Path = String(p)
        deleteAny('path', 'file', 'filepath', 'target')
      }
      const staged = getAny('Staged', 'staged', 'cached')
      if (staged !== undefined) {
        normalized.Staged = Boolean(staged)
        deleteAny('staged', 'cached')
      }
      const cwd = getAny('Cwd', 'cwd', 'dir', 'directory')
      if (cwd !== undefined) {
        normalized.Cwd = String(cwd)
        deleteAny('cwd', 'dir', 'directory')
      }
      break
    }
    case 'git_commit': {
      const message = getAny('Message', 'message', 'msg', 'summary', 'commit_message')
      if (message !== undefined) {
        normalized.Message = String(message)
        deleteAny('message', 'msg', 'summary', 'commit_message')
      }
      const files = getAny('Files', 'files', 'paths', 'file_list')
      if (files !== undefined) {
        normalized.Files = Array.isArray(files) ? files.map(String) : [String(files)]
        deleteAny('files', 'paths', 'file_list')
      }
      const cwd = getAny('Cwd', 'cwd', 'dir', 'directory')
      if (cwd !== undefined) {
        normalized.Cwd = String(cwd)
        deleteAny('cwd', 'dir', 'directory')
      }
      break
    }
    case 'start_process': {
      const cmd = getAny('CommandLine', 'commandline', 'command', 'cmd', 'command_line', 'script', 'exec')
      if (cmd !== undefined) {
        normalized.CommandLine = String(cmd)
        deleteAny('commandline', 'command', 'cmd', 'command_line', 'script', 'exec')
      }
      const cwd = getAny('Cwd', 'cwd', 'working_dir', 'working_directory', 'directory')
      if (cwd !== undefined) {
        normalized.Cwd = String(cwd)
        deleteAny('cwd', 'working_dir', 'working_directory', 'directory')
      }
      const name = getAny('Name', 'name', 'label')
      if (name !== undefined) {
        normalized.Name = String(name)
        deleteAny('name', 'label')
      }
      break
    }
    case 'read_process':
    case 'kill_process': {
      const id = getAny('ProcessId', 'processid', 'process_id', 'id', 'pid', 'name')
      if (id !== undefined) {
        normalized.ProcessId = String(id)
        deleteAny('processid', 'process_id', 'id', 'pid', 'name')
      }
      const tail = getAny('TailLines', 'taillines', 'tail_lines', 'lines')
      if (tail !== undefined && toolName === 'read_process') {
        normalized.TailLines = typeof tail === 'number' ? tail : parseInt(String(tail), 10)
        deleteAny('taillines', 'tail_lines', 'lines')
      }
      break
    }
    case 'todo_write': {
      const todos = getAny('Todos', 'todos', 'items', 'tasks', 'todo')
      if (todos !== undefined) {
        normalized.Todos = Array.isArray(todos) ? todos : []
        deleteAny('todos', 'items', 'tasks', 'todo')
      }
      break
    }
    case 'gitnexus_context': {
      const target = getAny('Target', 'target', 'symbol', 'file', 'path')
      if (target !== undefined) {
        normalized.Target = String(target)
        deleteAny('target', 'symbol', 'file', 'path')
      }
      break
    }
    case 'read_skill': {
      const name = getAny('Name', 'name', 'skill', 'skill_name', 'SkillName')
      if (name !== undefined) {
        normalized.Name = String(name)
        deleteAny('name', 'skill', 'skill_name', 'SkillName')
      }
      break
    }
    case 'ask_user': {
      const question = getAny('Question', 'question', 'prompt', 'message')
      if (question !== undefined) {
        normalized.Question = String(question)
        deleteAny('question', 'prompt', 'message')
      }
      const options = getAny('Options', 'options', 'choices')
      if (options !== undefined && Array.isArray(options)) {
        normalized.Options = options.map(String)
        deleteAny('options', 'choices')
      }
      break
    }
    case 'finish': {
      const summary = getAny('summary', 'Summary', 'message', 'text', 'result')
      if (summary !== undefined) {
        normalized.summary = String(summary)
        deleteAny('Summary', 'message', 'text', 'result')
      }
      const justification = getAny(
        'VerificationJustification',
        'verification_justification',
        'verification',
        'justification',
      )
      if (justification !== undefined) {
        normalized.VerificationJustification = String(justification)
        deleteAny('verification_justification', 'verification', 'justification')
      }
      break
    }
  }

  return normalized
}

// Single-sourced from the tool registry so the prompt, parser and validators
// can never disagree about what a tool requires.
export const TOOL_REQUIRED_PARAMETERS: Record<string, string[]> = Object.fromEntries(
  TOOL_REGISTRY.map((tool) => [
    tool.name,
    tool.params.filter((param) => param.required).map((param) => param.name),
  ]),
)

export function getRequiredParameters(toolName: string): string[] {
  return TOOL_REQUIRED_PARAMETERS[toolName] ?? []
}

export function getToolCorrectionExample(toolName: string): string {
  switch (toolName) {
    case 'run_command':
      return JSON.stringify(
        {
          thought: 'Execute bash command in the workspace',
          tool_call_name: 'run_command',
          parameter: { CommandLine: 'npm test' },
        },
        null,
        2,
      )
    case 'read_file':
      return JSON.stringify(
        {
          thought: 'Read file contents with line numbers',
          tool_call_name: 'read_file',
          parameter: { AbsolutePath: '/path/to/file.ts', StartLine: 1, EndLine: 80 },
        },
        null,
        2,
      )
    case 'write_file':
      return JSON.stringify(
        {
          thought: 'Write complete content to target file',
          tool_call_name: 'write_file',
          parameter: { TargetFile: 'src/example.ts', CodeContent: '// complete file code here\n' },
        },
        null,
        2,
      )
    case 'replace_file_content':
      return JSON.stringify(
        {
          thought: 'Surgically replace specific lines of code in file',
          tool_call_name: 'replace_file_content',
          parameter: {
            TargetFile: 'src/example.ts',
            TargetContent: '// exact old code lines to replace',
            ReplacementContent: '// new replacement code lines',
          },
        },
        null,
        2,
      )
    case 'list_directory':
      return JSON.stringify(
        {
          thought: 'List directory entries',
          tool_call_name: 'list_directory',
          parameter: { DirectoryPath: '.' },
        },
        null,
        2,
      )
    case 'grep_search':
      return JSON.stringify(
        {
          thought: 'Search codebase using regular expressions',
          tool_call_name: 'grep_search',
          parameter: { Query: 'functionName', Path: '.' },
        },
        null,
        2,
      )
    case 'gitnexus_query':
      return JSON.stringify(
        {
          thought: 'Search symbols and context in knowledge graph',
          tool_call_name: 'gitnexus_query',
          parameter: { Query: 'symbolName' },
        },
        null,
        2,
      )
    case 'read_skill':
      return JSON.stringify(
        {
          thought: 'Read guidelines and workflows of an active skill',
          tool_call_name: 'read_skill',
          parameter: { Name: 'skill_name' },
        },
        null,
        2,
      )
    case 'check_capabilities':
      return JSON.stringify(
        {
          thought: 'Check workspace capabilities, tools, and skills',
          tool_call_name: 'check_capabilities',
          parameter: {},
        },
        null,
        2,
      )
    case 'ask_user':
      return JSON.stringify(
        {
          thought: 'Ask user clarifying question',
          tool_call_name: 'ask_user',
          parameter: { Question: 'Do you prefer option A or option B?', Options: ['Option A', 'Option B'] },
        },
        null,
        2,
      )
    case 'finish':
    default:
      return JSON.stringify(
        {
          thought: 'All tasks completed and verified',
          tool_call_name: 'finish',
          parameter: { summary: 'Completed requested changes and verified with tests' },
        },
        null,
        2,
      )
  }
}

/**
 * Pre-sanitizes and repairs common LLM JSON syntax errors (unescaped newlines, single quotes, comments, trailing commas).
 */
export function repairJsonString(raw: string): string {
  let s = raw.trim()

  // 1. Strip markdown fences if wrapping the string
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()

  // 2. Normalize Python boolean and null tokens outside strings
  s = s.replace(/\bTrue\b/g, 'true').replace(/\bFalse\b/g, 'false').replace(/\bNone\b/g, 'null')

  // 3. String-aware pass: sanitize unescaped literal control characters inside string literals,
  // normalize single-quoted string literals to standard JSON double quotes,
  // and strip JS-style line/block comments outside strings
  let inStr = false
  let escaped = false
  let quoteChar = '"'
  let out = ''

  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (inStr) {
      if (escaped) {
        out += ch
        escaped = false
      } else if (ch === '\\') {
        out += ch
        escaped = true
      } else if (ch === quoteChar) {
        out += '"'
        inStr = false
      } else if (ch === '\n') {
        out += '\\n'
      } else if (ch === '\r') {
        // drop CR
      } else if (ch === '\t') {
        out += '\\t'
      } else if (quoteChar === "'" && ch === '"') {
        out += '\\"'
      } else {
        out += ch
      }
    } else {
      if (ch === '"' || ch === "'") {
        inStr = true
        quoteChar = ch
        out += '"'
      } else if (ch === '/' && s[i + 1] === '/') {
        while (i < s.length && s[i] !== '\n') i++
      } else if (ch === '/' && s[i + 1] === '*') {
        i += 2
        while (i < s.length - 1 && !(s[i] === '*' && s[i + 1] === '/')) i++
        i++
      } else {
        out += ch
      }
    }
  }
  s = out

  // 4. Strip trailing commas before } or ]
  s = s.replace(/,\s*([}\]])/g, '$1')

  return s
}

export const TOOL_PARAMETER_ALLOWLIST: Record<string, Set<string>> = {
  run_command: new Set([
    'commandline', 'command', 'cmd', 'command_line', 'script', 'exec',
    'cwd', 'working_dir', 'working_directory', 'directory',
  ]),
  read_file: new Set([
    'absolutepath', 'path', 'file', 'filepath', 'file_path', 'target_file', 'filename', 'targetfile',
    'startline', 'start_line', 'start', 'from',
    'endline', 'end_line', 'end', 'to',
    'offset', 'limit', 'count', 'lines',
    'outline', 'symbols', 'symbol_outline',
  ]),
  read_file_full: new Set([
    'absolutepath', 'path', 'file', 'filepath', 'file_path', 'target_file', 'filename', 'targetfile',
  ]),
  copy_file_to_chat: new Set([
    'absolutepath', 'path', 'file', 'filepath', 'file_path', 'target_file', 'filename', 'targetfile',
  ]),
  write_file: new Set([
    'targetfile', 'path', 'file', 'filepath', 'file_path', 'filename', 'absolutepath',
    'codecontent', 'content', 'code', 'text', 'file_content', 'body',
    'overwrite',
  ]),
  replace_file_content: new Set([
    'targetfile', 'path', 'file', 'filepath', 'file_path', 'filename', 'absolutepath',
    'targetcontent', 'target_content', 'old_content', 'search', 'find', 'old_str', 'target', 'old_string', 'search_string',
    'replacementcontent', 'replacement_content', 'new_content', 'replace', 'new_str', 'replacement', 'new_string', 'replace_string',
    'occurrence', 'match_index', 'nth',
  ]),
  list_directory: new Set([
    'directorypath', 'path', 'dir', 'directory', 'folder', 'dir_path',
    'recursive',
    'depth', 'max_depth',
  ]),
  grep_search: new Set([
    'query', 'search', 'term', 'pattern', 'keyword',
    'path', 'dir', 'subfolder',
    'glob', 'file_glob', 'include',
    'context', 'context_lines',
    'maxresults', 'max_results', 'limit',
  ]),
  gitnexus_query: new Set([
    'query', 'search', 'term', 'pattern', 'keyword',
  ]),
  gitnexus_context: new Set([
    'target', 'symbol', 'file', 'path',
  ]),
  read_skill: new Set([
    'name', 'skill', 'skill_name', 'skillname',
  ]),
  check_capabilities: new Set([]),
  ask_user: new Set([
    'question', 'prompt', 'message',
    'options', 'choices',
  ]),
  finish: new Set([
    'summary', 'message', 'text', 'result',
    'verificationjustification', 'verification_justification', 'verification', 'justification',
  ]),
  apply_patch: new Set([
    'targetfile', 'path', 'file', 'filepath', 'file_path', 'filename', 'absolutepath',
    'edits', 'edit', 'patches', 'hunks', 'changes',
  ]),
  multi_edit: new Set([
    'edits', 'edit', 'patches', 'hunks', 'changes',
  ]),
  move_file: new Set([
    'sourcepath', 'source', 'from', 'old_path', 'oldpath',
    'targetpath', 'target', 'to', 'new_path', 'newpath',
    'overwrite',
  ]),
  delete_file: new Set([
    'targetfile', 'path', 'file', 'filepath', 'file_path', 'filename', 'absolutepath',
  ]),
  glob: new Set([
    'pattern', 'glob', 'query', 'files',
    'path', 'dir', 'directory', 'cwd',
    'maxresults', 'max_results', 'limit',
  ]),
  git_status: new Set(['cwd', 'path', 'dir', 'directory']),
  git_diff: new Set([
    'path', 'file', 'filepath', 'target',
    'staged', 'cached',
    'cwd', 'dir', 'directory',
  ]),
  git_commit: new Set([
    'message', 'msg', 'summary', 'commit_message',
    'files', 'paths', 'file_list',
    'cwd', 'dir', 'directory',
  ]),
  start_process: new Set([
    'commandline', 'command', 'cmd', 'command_line', 'script', 'exec',
    'cwd', 'working_dir', 'working_directory', 'directory',
    'name', 'label',
  ]),
  read_process: new Set([
    'processid', 'process_id', 'id', 'pid', 'name',
    'taillines', 'tail_lines', 'lines',
  ]),
  kill_process: new Set([
    'processid', 'process_id', 'id', 'pid', 'name',
  ]),
  todo_write: new Set(['todos', 'items', 'tasks', 'todo']),
}

export const ALL_KNOWN_PARAMETER_KEYS = new Set<string>()
for (const set of Object.values(TOOL_PARAMETER_ALLOWLIST)) {
  for (const k of set) ALL_KNOWN_PARAMETER_KEYS.add(k)
}
ALL_KNOWN_PARAMETER_KEYS.add('parameter')
ALL_KNOWN_PARAMETER_KEYS.add('parameters')
ALL_KNOWN_PARAMETER_KEYS.add('arguments')
ALL_KNOWN_PARAMETER_KEYS.add('args')
ALL_KNOWN_PARAMETER_KEYS.add('action_input')
ALL_KNOWN_PARAMETER_KEYS.add('input')
ALL_KNOWN_PARAMETER_KEYS.add('tool_call_name')
ALL_KNOWN_PARAMETER_KEYS.add('tool_name')
ALL_KNOWN_PARAMETER_KEYS.add('tool')
ALL_KNOWN_PARAMETER_KEYS.add('action')
ALL_KNOWN_PARAMETER_KEYS.add('thought')
ALL_KNOWN_PARAMETER_KEYS.add('thinking')

export function robustParseJsonArgs(jsonStr: string, toolName?: string): Record<string, any> {
  // 1. Direct standard parse
  try {
    return JSON.parse(jsonStr)
  } catch {}

  // 2. Pre-sanitize and repair common syntax issues
  try {
    const repaired = repairJsonString(jsonStr)
    return JSON.parse(repaired)
  } catch {}

  // 3. Intelligent boundary-aware property extraction
  // Avoids truncating multiline strings (like CodeContent or ReplacementContent)
  // by only recognizing authorized parameter keys for the active tool.
  const args: Record<string, any> = {}
  const normalizedTool = toolName ? normalizeToolName(toolName) : undefined
  const allowedKeys =
    normalizedTool && TOOL_PARAMETER_ALLOWLIST[normalizedTool]
      ? TOOL_PARAMETER_ALLOWLIST[normalizedTool]
      : ALL_KNOWN_PARAMETER_KEYS

  const propertyKeyRegex = /(?:^|\{|\,)\s*"([a-zA-Z0-9_]+)"\s*:\s*/g
  const keys: { name: string; valueStartIndex: number }[] = []
  const seenKeyNames = new Set<string>()
  let keyMatch: RegExpExecArray | null

  while ((keyMatch = propertyKeyRegex.exec(jsonStr)) !== null) {
    const keyName = keyMatch[1]
    const lowerKey = keyName.toLowerCase()
    if (allowedKeys.has(lowerKey) && !seenKeyNames.has(lowerKey)) {
      seenKeyNames.add(lowerKey)
      keys.push({
        name: keyName,
        valueStartIndex: keyMatch.index + keyMatch[0].length,
      })
    }
  }

  if (keys.length === 0) return args

  const lastBrace = jsonStr.lastIndexOf('}')
  const endLimit = lastBrace !== -1 ? lastBrace : jsonStr.length

  for (let i = 0; i < keys.length; i++) {
    const currentKey = keys[i]
    const nextKey = keys[i + 1]

    let sliceEnd: number
    if (nextKey) {
      const precedingText = jsonStr.slice(currentKey.valueStartIndex, nextKey.valueStartIndex)
      const commaIndex = precedingText.lastIndexOf(',')
      sliceEnd =
        commaIndex !== -1
          ? currentKey.valueStartIndex + commaIndex
          : nextKey.valueStartIndex - nextKey.name.length - 3
    } else {
      sliceEnd = endLimit
    }

    let rawVal = jsonStr.slice(currentKey.valueStartIndex, sliceEnd).trim()
    if (rawVal.endsWith(',')) {
      rawVal = rawVal.slice(0, -1).trim()
    }

    if (rawVal === 'true' || rawVal === 'True') {
      args[currentKey.name] = true
    } else if (rawVal === 'false' || rawVal === 'False') {
      args[currentKey.name] = false
    } else if (rawVal === 'null' || rawVal === 'None') {
      args[currentKey.name] = null
    } else if (/^-?\d+$/.test(rawVal)) {
      args[currentKey.name] = parseInt(rawVal, 10)
    } else if (/^-?\d+\.\d+$/.test(rawVal)) {
      args[currentKey.name] = parseFloat(rawVal)
    } else if (rawVal.startsWith('"')) {
      let innerStr = rawVal.slice(1)
      // Find terminating quote while guarding against trailing envelope braces (e.g. `"\n}`)
      const lastQuote = innerStr.lastIndexOf('"')
      if (lastQuote !== -1) {
        innerStr = innerStr.slice(0, lastQuote)
      } else if (innerStr.endsWith('"')) {
        innerStr = innerStr.slice(0, -1)
      }
      try {
        args[currentKey.name] = JSON.parse(`"${innerStr}"`)
      } catch {
        // If unescaped quotes inside code broke standard JSON, preserve full content!
        args[currentKey.name] = innerStr
          .replace(/\\n/g, '\n')
          .replace(/\\t/g, '\t')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\')
      }
    } else if (rawVal.startsWith("'")) {
      let innerStr = rawVal.slice(1)
      const lastQuote = innerStr.lastIndexOf("'")
      if (lastQuote !== -1) {
        innerStr = innerStr.slice(0, lastQuote)
      } else if (innerStr.endsWith("'")) {
        innerStr = innerStr.slice(0, -1)
      }
      args[currentKey.name] = innerStr
    } else {
      try {
        args[currentKey.name] = JSON.parse(rawVal)
      } catch {
        args[currentKey.name] = rawVal
      }
    }
  }

  return args
}

function extractArgsFromBody(body: string, toolName?: string): Record<string, any> {
  const firstBrace = body.indexOf('{')
  if (firstBrace === -1) return {}

  // Prefer balanced scan so sibling or parent closing braces don't leak into the parameter object
  const balanced = scanBalancedObject(body, firstBrace)
  if (balanced) {
    return robustParseJsonArgs(balanced.trim(), toolName)
  }

  const lastBrace = body.lastIndexOf('}')
  if (lastBrace > firstBrace) {
    const jsonStr = body.slice(firstBrace, lastBrace + 1).trim()
    return robustParseJsonArgs(jsonStr, toolName)
  }

  return {}
}

function extractDsmlToolCalls(text: string): ToolCall[] {
  const dsmlCalls: ToolCall[] = []
  const invokeRegex = /<[|｜]{2}DSML[|｜]{2}\s*invoke\s+name=["']?([^"'\s>]+)["']?[^>]*>([\s\S]*?)(?:<\/[|｜]{2}DSML[|｜]{2}\s*invoke>|(?=<[|｜]{2}DSML[|｜]{2}\s*invoke)|$)/gi
  let match: RegExpExecArray | null

  let idx = 0
  while ((match = invokeRegex.exec(text)) !== null) {
    const toolName = normalizeToolName(match[1].trim())
    const invokeBody = match[2].trim()
    let args: Record<string, any> = {}

    // 1. Try parsing DSML parameter tags: <｜｜DSML｜｜ parameter name="...">value</｜｜DSML｜｜ parameter>
    const paramRegex = /<[|｜]{2}DSML[|｜]{2}\s*parameter\s+name=["']?([^"'\s>]+)["']?[^>]*>([\s\S]*?)<\/[|｜]{2}DSML[|｜]{2}\s*parameter>/gi
    let pMatch: RegExpExecArray | null
    while ((pMatch = paramRegex.exec(invokeBody)) !== null) {
      const pName = pMatch[1].trim()
      const rawVal = pMatch[2].trim()
      if (rawVal === 'true' || rawVal === 'True') args[pName] = true
      else if (rawVal === 'false' || rawVal === 'False') args[pName] = false
      else if (/^-?\d+$/.test(rawVal)) args[pName] = parseInt(rawVal, 10)
      else if (/^-?\d+\.\d+$/.test(rawVal)) args[pName] = parseFloat(rawVal)
      else {
        try {
          args[pName] = JSON.parse(rawVal)
        } catch {
          args[pName] = rawVal
        }
      }
    }

    // 2. If no parameter tags found, check if invokeBody has JSON arguments { ... }
    if (Object.keys(args).length === 0) {
      args = extractArgsFromBody(invokeBody, toolName)
    }

    // 3. If parameters were packed under "parameter", "parameters", "arguments", or "args", unpack them
    const nested = args.parameter ?? args.parameters ?? args.arguments ?? args.args
    if (nested) {
      if (typeof nested === 'object' && nested !== null) {
        args = { ...nested, ...args }
      } else if (typeof nested === 'string' && nested.trim().startsWith('{')) {
        try {
          const parsedNested = JSON.parse(repairJsonString(nested))
          if (parsedNested && typeof parsedNested === 'object') {
            args = { ...parsedNested, ...args }
          }
        } catch {
          const extracted = extractArgsFromBody(nested, toolName)
          if (Object.keys(extracted).length > 0) {
            args = { ...extracted, ...args }
          }
        }
      }
      delete args.parameter
      delete args.parameters
      delete args.arguments
      delete args.args
    }
    delete args.tool_call_name
    delete args.name

    args = normalizeParameterKeys(toolName, args)

    if (Object.keys(args).length > 0 || invokeBody.includes('{}')) {
      dsmlCalls.push({
        id: `call_${Date.now()}_dsml_${Math.random().toString(36).slice(2, 7)}_${idx++}`,
        name: toolName,
        arguments: args,
        rawXml: match[0],
      })
    }
  }

  return dsmlCalls
}

function scanBalancedObject(text: string, start: number): string | null {
  let depth = 0
  let inStr = false
  let quoteChar = '"'
  let escaped = false

  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inStr) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === quoteChar) {
        inStr = false
      }
    } else if (ch === '"' || ch === "'") {
      inStr = true
      quoteChar = ch
    } else if (ch === '{') {
      depth++
    } else if (ch === '}') {
      depth--
      if (depth === 0) {
        return text.slice(start, i + 1)
      }
    }
  }

  // Salvage truncated JSON at EOF if depth > 0 and tool invocation is present
  if (depth > 0 && /["'](?:tool_call_name|tool_name|tool|action)["']/i.test(text.slice(start))) {
    let salvaged = text.slice(start)
    if (inStr) salvaged += quoteChar
    while (depth-- > 0) salvaged += '}'
    return salvaged
  }

  return null
}

/**
 * Strict balanced-object scan. Unlike `scanBalancedObject`, it never appends
 * missing quotes/braces: a truncated response returns null. Used to decide
 * whether a mutating call may be executed.
 */
export function scanBalancedObjectStrict(text: string, start: number): string | null {
  let depth = 0
  let inStr = false
  let quoteChar = '"'
  let escaped = false

  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inStr) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === quoteChar) {
        inStr = false
      }
    } else if (ch === '"' || ch === "'") {
      inStr = true
      quoteChar = ch
    } else if (ch === '{') {
      depth++
    } else if (ch === '}') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }

  return null
}

function scanBalancedArray(text: string, start: number): string | null {
  let depth = 0
  let inStr = false
  let quoteChar = '"'
  let escaped = false

  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inStr) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === quoteChar) {
        inStr = false
      }
    } else if (ch === '"' || ch === "'") {
      inStr = true
      quoteChar = ch
    } else if (ch === '[') {
      depth++
    } else if (ch === ']') {
      depth--
      if (depth === 0) {
        return text.slice(start, i + 1)
      }
    }
  }
  return null
}

interface Envelope {
  thought?: string
  name: unknown
  args: Record<string, any>
  raw: string
}

/**
 * Checks if a position in text looks like the start of a tool call envelope object,
 * regardless of key ordering (e.g. parameter or thought before tool_call_name).
 */
function isToolEnvelopeOpening(text: string, openIdx: number): boolean {
  if (text[openIdx] !== '{') return false
  const preview = text.slice(openIdx, openIdx + 4000)
  return /["'](?:tool_call_name|tool_name|tool|action)["']|["'](?:parameter|parameters|arguments|args)["']\s*:\s*\{|["']finish["']/i.test(
    preview,
  )
}

/**
 * Parse one or more JSON tool envelopes (arrays or multiple objects).
 */
function parseEnvelopes(text: string): {
  envelopes: Envelope[]
  formatError?: string
  finished?: boolean
  summary?: string
  verificationJustification?: string
} {
  const envelopes: Envelope[] = []

  // 1. Check for JSON array: [ { ... }, { ... } ]
  // Only accept an array whose items are tool envelopes. Tool parameters can
  // legitimately contain arrays (e.g. Todos, Edits), so the first "[" in the
  // text is not necessarily the envelope array.
  const looksLikeEnvelopeArray = (value: unknown): boolean =>
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => {
      if (!item || typeof item !== 'object') return false
      const record = item as Record<string, unknown>
      return Boolean(
        record.tool_call_name ??
          record.tool_name ??
          record.tool ??
          record.action ??
          record.finish,
      )
    })

  let bracket = text.indexOf('[')
  while (bracket !== -1) {
    const rawArr = scanBalancedArray(text, bracket)
    if (rawArr) {
      try {
        const repaired = repairJsonString(rawArr)
        const parsed = JSON.parse(repaired)
        if (looksLikeEnvelopeArray(parsed)) {
          for (const item of parsed) {
            if (item && typeof item === 'object') {
              const rawName =
                item.tool_call_name ??
                item.tool_name ??
                item.tool ??
                item.action ??
                (item.finish ? 'finish' : undefined)
              const name = typeof rawName === 'string' ? normalizeToolName(rawName) : rawName

              const rawArgs =
                item.parameter ??
                item.parameters ??
                item.arguments ??
                item.args ??
                item.action_input ??
                item.input ??
                {}
              const args =
                typeof name === 'string'
                  ? normalizeParameterKeys(name, rawArgs && typeof rawArgs === 'object' ? rawArgs : {})
                  : rawArgs

              if (name === 'finish') {
                return {
                  envelopes: [],
                  finished: true,
                  summary: args?.summary ?? args?.message ?? item.thought ?? '',
                  verificationJustification: args?.VerificationJustification,
                }
              }

              envelopes.push({
                thought: typeof item.thought === 'string' ? item.thought : (typeof item.thinking === 'string' ? item.thinking : undefined),
                name,
                args: typeof args === 'object' && args !== null ? args : {},
                raw: rawArr,
              })
            }
          }
          if (envelopes.length > 0) {
            return { envelopes }
          }
        }
      } catch {}
    }
    bracket = text.indexOf('[', bracket + 1)
  }

  // 2. Scan all balanced { ... } objects that look like tool envelopes
  let searchPos = 0
  while (searchPos < text.length) {
    const openIdx = text.indexOf('{', searchPos)
    if (openIdx === -1) break

    if (!isToolEnvelopeOpening(text, openIdx)) {
      searchPos = openIdx + 1
      continue
    }

    const rawObj = scanBalancedObject(text, openIdx)
    if (!rawObj) {
      searchPos = openIdx + 1
      continue
    }

    if (/["'](?:tool_call_name|tool_name|tool|action|finish)["']/i.test(rawObj)) {
      let parsedObj: any = null

      try {
        const repaired = repairJsonString(rawObj)
        parsedObj = JSON.parse(repaired)
      } catch {
        parsedObj = null
      }

      if (parsedObj && typeof parsedObj === 'object') {
        // Handle object containing "tool_calls" array
        const callsArray = parsedObj.tool_calls || parsedObj.tools
        if (Array.isArray(callsArray) && callsArray.length > 0) {
          for (const c of callsArray) {
            const rawName = c.tool_call_name ?? c.tool_name ?? c.tool ?? c.action ?? c.name
            const name = typeof rawName === 'string' ? normalizeToolName(rawName) : rawName
            const rawArgs = c.parameter ?? c.parameters ?? c.arguments ?? c.args ?? c.action_input ?? c.input ?? {}
            const args = typeof name === 'string' ? normalizeParameterKeys(name, rawArgs) : rawArgs

            if (name === 'finish') {
              return {
                envelopes: [],
                finished: true,
                summary: args?.summary ?? args?.message ?? parsedObj.thought ?? '',
                verificationJustification: args?.VerificationJustification,
              }
            }

            envelopes.push({
              thought: typeof parsedObj.thought === 'string' ? parsedObj.thought : (typeof parsedObj.thinking === 'string' ? parsedObj.thinking : undefined),
              name,
              args: typeof args === 'object' && args !== null ? args : {},
              raw: rawObj,
            })
          }
        } else {
          const rawName =
            parsedObj.tool_call_name ??
            parsedObj.tool_name ??
            parsedObj.tool ??
            parsedObj.action ??
            (parsedObj.finish ? 'finish' : undefined)
          const name = typeof rawName === 'string' ? normalizeToolName(rawName) : rawName

          const rawArgs =
            parsedObj.parameter ??
            parsedObj.parameters ??
            parsedObj.arguments ??
            parsedObj.args ??
            parsedObj.action_input ??
            parsedObj.input ??
            {}
          const args = typeof name === 'string' ? normalizeParameterKeys(name, rawArgs) : rawArgs

          if (name === 'finish') {
            return {
              envelopes: [],
              finished: true,
              summary: args?.summary ?? args?.message ?? parsedObj.thought ?? '',
              verificationJustification: args?.VerificationJustification,
            }
          }

          envelopes.push({
            thought: typeof parsedObj.thought === 'string' ? parsedObj.thought : (typeof parsedObj.thinking === 'string' ? parsedObj.thinking : undefined),
            name,
            args: typeof args === 'object' && args !== null ? args : {},
            raw: rawObj,
          })
        }
      } else {
        // Regex salvage for unescaped code content
        const nameMatch = /"(?:tool_call_name|tool_name|tool|action)"\s*:\s*("([^"]+)"|null)/i.exec(rawObj)
        const thoughtMatch = /"(?:thought|thinking)"\s*:\s*"((?:[^"\\]|\\.)*)"/i.exec(rawObj)
        let thought: string | undefined
        if (thoughtMatch) {
          try {
            thought = JSON.parse(`"${thoughtMatch[1]}"`)
          } catch {
            thought = thoughtMatch[1]
          }
        }

        const rawName = nameMatch?.[2] ?? null
        const name = typeof rawName === 'string' ? normalizeToolName(rawName) : rawName

        const paramMatch = /"(?:parameter|parameters|arguments|args)"\s*:\s*\{/i.exec(rawObj)
        let args: Record<string, any> = {}
        if (paramMatch) {
          const sliceStart = paramMatch.index + paramMatch[0].length - 1
          const sliceEnd = rawObj.lastIndexOf('}')
          if (sliceEnd > sliceStart) {
            args = extractArgsFromBody(rawObj.slice(sliceStart, sliceEnd + 1), name || undefined)
          }
        }

        if (name === 'finish') {
          return {
            envelopes: [],
            finished: true,
            summary: args.summary ?? args.message ?? thought ?? '',
            verificationJustification: args.VerificationJustification,
          }
        }

        if (name) {
          args = normalizeParameterKeys(name, args)
          envelopes.push({
            thought,
            name,
            args,
            raw: rawObj,
          })
        }
      }
    }

    searchPos = openIdx + Math.max(1, rawObj.length)
  }

  if (envelopes.length > 0) {
    const invalid = envelopes.find((e) => typeof e.name !== 'string' || !e.name.trim())
    if (invalid && envelopes.length === 1) {
      return {
        envelopes: [],
        formatError: '"tool_call_name" must be a tool name string. To end the task use "tool_call_name": "finish" with parameter {"summary": "..."}.',
      }
    }
    return { envelopes: envelopes.filter((e) => typeof e.name === 'string' && e.name.trim()) }
  }

  return { envelopes: [] }
}

/**
 * Inspects unparseable or rejected raw response text and produces an exact diagnostic
 * with specific problem description and concrete correction example.
 */
export function diagnoseFailure(rawText: string): ToolCallDiagnostic {
  const trimmed = rawText.trim()

  // 1. Check for doubt or helplessness:
  if (
    /i (?:don't|do not|cannot|can't) have (?:access|the ability|tools|terminal|bash)|as an ai language model|i am unable to execute/i.test(
      trimmed,
    )
  ) {
    return {
      type: 'DOUBT_OR_HELPLESSNESS',
      message: 'Agent expressed doubt about tool access. All workspace tools are 100% active and autonomous.',
      suggestion: 'All workspace tools listed in the system prompt are fully active and authorized. Directly call the appropriate tool.',
      correctionExample: getToolCorrectionExample('run_command'),
    }
  }

  // 2. Check if a tool call was attempted but malformed
  const hasToolKeyword = /"tool_call_name"|"tool_name"|"tool"|"action"|"parameter"|<tool_call\b|<[|｜]{2}DSML/i.test(
    trimmed,
  )

  if (hasToolKeyword) {
    const toolNameMatch =
      /"(?:tool_call_name|tool_name|tool|action)"\s*:\s*("([^"]*)"|null|undefined)/i.exec(trimmed) ||
      /<tool_call\s+name=["']?([^"'>\s]+)/i.exec(trimmed) ||
      /<[|｜]{2}DSML[|｜]{2}\s*invoke\s+name=["']?([^"'>\s]+)/i.exec(trimmed)

    if (toolNameMatch) {
      const rawToolName = toolNameMatch[2] || toolNameMatch[1] || ''
      if (!rawToolName || rawToolName === 'null' || rawToolName === 'undefined') {
        return {
          type: 'MISSING_REQUIRED_PARAM',
          message: '"tool_call_name" must be a non-empty string naming a tool to invoke, or "finish" to complete the task.',
          suggestion: 'Provide a valid "tool_call_name" property string naming an active workspace tool.',
          correctionExample: getToolCorrectionExample('finish'),
        }
      }

      const normalized = normalizeToolName(rawToolName)
      const validTools = new Set([
        'run_command',
        'read_file',
        'read_file_full',
        'copy_file_to_chat',
        'write_file',
        'replace_file_content',
        'list_directory',
        'grep_search',
        'gitnexus_query',
        'gitnexus_context',
        'read_skill',
        'check_capabilities',
        'ask_user',
        'finish',
      ])

      if (!validTools.has(normalized)) {
        return {
          type: 'UNKNOWN_TOOL',
          toolName: rawToolName,
          message: `Unknown tool "${rawToolName}". Use one of: run_command, read_file, write_file, replace_file_content, list_directory, grep_search, gitnexus_query, read_skill, check_capabilities, ask_user, or finish.`,
          suggestion: `Select an authorized tool from the available tools list instead of "${rawToolName}".`,
          correctionExample: getToolCorrectionExample('run_command'),
        }
      }

      // Check required parameters
      const required = getRequiredParameters(normalized)
      for (const req of required) {
        if (!new RegExp(`"${req}"`, 'i').test(trimmed)) {
          return {
            type: 'MISSING_REQUIRED_PARAM',
            toolName: normalized,
            missingParams: [req],
            message: `Tool "${normalized}" was invoked, but required parameter "${req}" was missing.`,
            suggestion: `Provide the required parameter "${req}" in your parameter object as shown in the example.`,
            correctionExample: getToolCorrectionExample(normalized),
          }
        }
      }

      // Syntax error diagnosis
      const braceIndex = trimmed.indexOf('{')
      const snippet = braceIndex !== -1 ? trimmed.slice(braceIndex, braceIndex + 120) : trimmed.slice(0, 100)
      return {
        type: 'SYNTAX_ERROR',
        toolName: normalized,
        message: `JSON syntax error in tool call for "${normalized}". Ensure strings are enclosed in valid double quotes and commas are placed correctly.`,
        snippet,
        suggestion: 'Ensure your JSON response is well-formed with matching braces, escaped quotes (\\"), and no trailing commas.',
        correctionExample: getToolCorrectionExample(normalized),
      }
    }

    return {
      type: 'SYNTAX_ERROR',
      message: 'Tool call attempt detected, but the JSON envelope could not be parsed. Ensure the JSON is enclosed in valid double quotes with no syntax errors.',
      suggestion: 'Ensure your JSON response is well-formed with matching braces, escaped quotes (\\"), and no trailing commas.',
      correctionExample: getToolCorrectionExample('run_command'),
    }
  }

  // 3. Conversational prose without tool invocation
  return {
    type: 'CONVERSATIONAL_PROSE',
    message: 'Your response was conversational prose without invoking an autonomous tool. You must invoke a tool to read, write, run commands, or finish the task.',
    suggestion: 'Do not reply with conversational text alone. Output a JSON tool call object immediately to execute work or call "finish" if done.',
    correctionExample: getToolCorrectionExample('run_command'),
  }
}

/**
 * Heuristic: does the raw response end in the middle of a tool envelope?
 *
 * JSON envelopes: every object that looks like a tool call must have a
 * balanced close. XML/DSML: an opening tag without its matching close is
 * treated as truncated.
 */
export function looksTruncatedToolResponse(text: string): boolean {
  const openCount = (text.match(/<tool_call\b/gi) || []).length
  const closeCount = (text.match(/<\/tool_call>/gi) || []).length
  if (openCount > closeCount) return true
  const dsmlOpen = (text.match(/<[|｜]{2}DSML[|｜]{2}\s*invoke\b/gi) || []).length
  const dsmlClose = (text.match(/<\/[|｜]{2}DSML[|｜]{2}\s*invoke>/gi) || []).length
  if (dsmlOpen > dsmlClose) return true

  if (!/["'](?:tool_call_name|tool_name|tool|action)["']/i.test(text)) return false

  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue
    if (!isToolEnvelopeOpening(text, i)) continue
    if (scanBalancedObjectStrict(text, i) === null) return true
  }
  return false
}

const FENCED_TOOL_OPEN = /```(?:tool|tool_call|tool-call)[ \t]*\r?\n/gi

/**
 * Protocol v2: a fenced ```tool block containing one JSON envelope (or array).
 * Only the last complete block is used, so a provider that stops mid-stream
 * cannot leave a half-parsed action. Returns null when no complete block exists.
 */
function parseFencedToolBlocks(text: string): {
  parsed: ReturnType<typeof parseEnvelopes>
  cleanedText: string
  truncated: boolean
} | null {
  const complete = /```(?:tool|tool_call|tool-call)[ \t]*\r?\n([\s\S]*?)```/gi
  const blocks: { content: string; start: number; end: number }[] = []
  let match: RegExpExecArray | null
  while ((match = complete.exec(text)) !== null) {
    blocks.push({ content: match[1], start: match.index, end: complete.lastIndex })
  }

  // An opening fence with no later closing fence means the reply was cut off.
  let truncated = false
  const lastEnd = blocks.length ? blocks[blocks.length - 1].end : 0
  const tail = text.slice(lastEnd)
  FENCED_TOOL_OPEN.lastIndex = 0
  if (FENCED_TOOL_OPEN.test(tail)) truncated = true

  if (!blocks.length) return null

  const last = blocks[blocks.length - 1]
  let cleanedText = text
  for (const block of [...blocks].reverse()) {
    cleanedText = cleanedText.slice(0, block.start) + cleanedText.slice(block.end)
  }

  return {
    parsed: parseEnvelopes(last.content),
    cleanedText: cleanedText.replace(/\n{3,}/g, '\n\n').trim(),
    truncated,
  }
}

/**
 * Universal XML & JSON parser for extracting <thought> and <tool_call> tags.
 */
export class ToolCallParser {
  /**
   * Check if a raw response contains any attempt to invoke a tool,
   * even if formatted incorrectly, unclosed, or in legacy DSML.
   */
  static hasToolCallAttempt(rawText: string): boolean {
    if (isMarkdownProtocol(rawText)) return true
    if (/```(?:tool|tool_call|tool-call)[ \t]*\r?\n/i.test(rawText)) return true
    return /"tool_call_name"|"tool_name"|"tool"|"action"|<tool_call\b|<[|｜]{2}DSML|name=["'](?:run_command|read_file|write_file|replace_file_content|list_directory|ask_user|grep_search|gitnexus_)/i.test(
      rawText,
    )
  }

  /**
   * Parse full assistant response text into message body, thinking trace, and tool calls.
   */
  static parse(rawText: string): ParsedAssistantResponse {
    rawText = rawText.replace(/\[\[TASK_COMPLETE\]\]/gi, '').trimEnd()
    const fenced = parseFencedToolBlocks(rawText)
    let cleanText = fenced ? fenced.cleanedText : rawText
    let thinking: ThinkingBlock | undefined
    const toolCalls: ToolCall[] = []
    const invalidToolCalls: NonNullable<ParsedAssistantResponse['invalidToolCalls']> = []
    const truncated = looksTruncatedToolResponse(rawText) || Boolean(fenced?.truncated)

    // 0. Primary format: JSON envelopes (single or batched array/multi-object).
    // A fenced ```tool block (protocol v2) is parsed with the same envelope logic.
    const jsonParsed = fenced ? fenced.parsed : parseEnvelopes(rawText)
    if (jsonParsed.finished) {
      return {
        cleanContent: String(jsonParsed.summary ?? '').trim(),
        thinking,
        toolCalls: [],
        finished: true,
        truncated,
        ...(jsonParsed.verificationJustification
          ? { verificationJustification: String(jsonParsed.verificationJustification) }
          : {}),
      }
    }
    if (jsonParsed.formatError) {
      return {
        cleanContent: '',
        thinking,
        toolCalls: [],
        formatError: jsonParsed.formatError,
        diagnostic: diagnoseFailure(rawText),
        truncated,
      }
    }

    if (jsonParsed.envelopes.length > 0) {
      const firstThought = jsonParsed.envelopes.find((e) => e.thought)?.thought
      if (firstThought) {
        thinking = { content: firstThought.trim() }
      }
      for (let i = 0; i < jsonParsed.envelopes.length; i++) {
        const env = jsonParsed.envelopes[i]
        const toolName = normalizeToolName(String(env.name).trim())
        const normalizedArgs = normalizeParameterKeys(toolName, env.args)

        // Validate required parameters for known tools
        const required = getRequiredParameters(toolName)
        const missing = required.filter(
          (req) => normalizedArgs[req] === undefined || normalizedArgs[req] === null,
        )
        const id = `call_${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${i}`
        if (missing.length > 0) {
          invalidToolCalls.push({
            id,
            name: toolName,
            arguments: normalizedArgs,
            error: `Missing required parameter(s): ${missing.join(', ')}.`,
          })
          continue
        }

        toolCalls.push({
          id,
          name: toolName,
          arguments: normalizedArgs,
          rawXml: env.raw,
        })
      }
      if (toolCalls.length > 0 || invalidToolCalls.length > 0) {
        return {
          cleanContent: '',
          thinking,
          toolCalls,
          invalidToolCalls,
          truncated,
        }
      }
    }

    // 0b. Markdown protocol format (===Files===, ===Need===, ===Debug===, File: <path>, etc.)
    const protocolParsed = parseMarkdownProtocolResponse(rawText)
    if (protocolParsed) {
      if (protocolParsed.finished) return protocolParsed
      if (protocolParsed.toolCalls.length > 0) {
        for (let i = 0; i < protocolParsed.toolCalls.length; i++) {
          const call = protocolParsed.toolCalls[i]
          const toolName = normalizeToolName(call.name)
          const normalizedArgs = normalizeParameterKeys(toolName, call.arguments)
          const required = getRequiredParameters(toolName)
          const missing = required.filter(
            (req) => normalizedArgs[req] === undefined || normalizedArgs[req] === null,
          )
          if (missing.length > 0) {
            invalidToolCalls.push({
              id: call.id,
              name: toolName,
              arguments: normalizedArgs,
              error: `Missing required parameter(s): ${missing.join(', ')}.`,
            })
          } else {
            toolCalls.push({
              id: call.id,
              name: toolName,
              arguments: normalizedArgs,
              rawXml: call.rawXml,
            })
          }
        }
        if (toolCalls.length > 0 || invalidToolCalls.length > 0) {
          return {
            cleanContent: protocolParsed.cleanContent,
            thinking: protocolParsed.thinking,
            toolCalls,
            ...(invalidToolCalls.length > 0 ? { invalidToolCalls } : {}),
            truncated: protocolParsed.truncated || truncated,
          }
        }
      }
      if (protocolParsed.formatError) {
        return {
          cleanContent: protocolParsed.cleanContent,
          thinking: protocolParsed.thinking,
          toolCalls: [],
          formatError: protocolParsed.formatError,
          diagnostic: {
            type: 'SYNTAX_ERROR',
            message: protocolParsed.formatError,
            suggestion:
              'Reply strictly using the Markdown Section format: ===Plan===, ===Need=== (file paths to inspect, or None), ===Files=== (File: <path> with code fence or SEARCH/REPLACE, or None), ===Explanation===, and ===Debug=== (bash commands to verify).',
            correctionExample: `===Plan===\n- [ ] Inspect codebase\n======\n\n===Need===\nsrc/index.ts\n======\n\n===Files===\nNone\n======\n\n===Explanation===\nReading src/index.ts first before making edits.\n======\n\n===Debug===\n\`\`\`bash\nnpm test\n\`\`\`\n======`,
          },
          truncated: protocolParsed.truncated || truncated,
        }
      }
    }

    // 1. Extract thinking block: <thought>...</thought> or <thinking>...</thinking>
    const thoughtRegex = /<(?:thought|thinking)>([\s\S]*?)<\/(?:thought|thinking)>/i
    const thoughtMatch = thoughtRegex.exec(cleanText)
    if (thoughtMatch) {
      thinking = {
        content: thoughtMatch[1].trim(),
      }
      cleanText = cleanText.replace(thoughtRegex, '').trim()
    }

    // 2. Scan all tool block openings: <tool_call name="...">
    const toolStartRegex = /<tool_call\s+name=["']([^"']+)["'][^>]*>/gi
    const starts: { index: number; length: number; name: string; fullMatch: string }[] = []
    let m: RegExpExecArray | null

    while ((m = toolStartRegex.exec(cleanText)) !== null) {
      starts.push({
        index: m.index,
        length: m[0].length,
        name: normalizeToolName(m[1].trim()),
        fullMatch: m[0],
      })
    }

    // 3. For each opening tag, determine boundary and extract arguments
    for (let i = 0; i < starts.length; i++) {
      const cur = starts[i]
      const bodyStartIndex = cur.index + cur.length
      const nextStart = i + 1 < starts.length ? starts[i + 1].index : cleanText.length

      const chunk = cleanText.slice(bodyStartIndex, nextStart)

      // Look for closing tag in this chunk: </tool_call>
      const closeRegex = /<\/tool_call>/i
      const closeMatch = closeRegex.exec(chunk)

      const body = closeMatch ? chunk.slice(0, closeMatch.index) : chunk
      let parsedArgs = extractArgsFromBody(body, cur.name)
      parsedArgs = normalizeParameterKeys(cur.name, parsedArgs)

      // Accept if arguments were extracted or if body is explicitly empty object
      if (Object.keys(parsedArgs).length > 0 || body.trim() === '{}') {
        // Sanity check: do not accept obviously truncated code fragments in write_file
        if (cur.name === 'write_file' && typeof parsedArgs.CodeContent === 'string') {
          const trimmed = parsedArgs.CodeContent.trim()
          if (trimmed.length < 50 && /^(?:import|export)\s+.*?\s+from\s*["']?$/m.test(trimmed)) {
            continue
          }
        }

        toolCalls.push({
          id: `call_${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${i}`,
          name: cur.name,
          arguments: parsedArgs,
          rawXml: cleanText.slice(
            cur.index,
            closeMatch ? bodyStartIndex + closeMatch.index + closeMatch[0].length : nextStart,
          ),
        })
      }
    }

    // 3b. Fallback: Parse DSML tool calls if model used DSML invoke format
    if (toolCalls.length === 0) {
      const dsmlCalls = extractDsmlToolCalls(cleanText)
      toolCalls.push(...dsmlCalls)
    }

    // 4. Clean user-facing text: strip tool blocks and formatting artifacts
    cleanText = cleanText
      .replace(/<tool_call\s+name=["'][^"']+["'][\s\S]*?<\/tool_call>/gi, '')
      .replace(/<tool_call[\s\S]*?<\/tool_call>/gi, '')
      .replace(/<tool_call\s+name=["'][^"']+["'][^>]*>/gi, '')
      .replace(/<\/tool_call>/gi, '')
      .replace(/<[|｜]{2}DSML[|｜]{2}[\s\S]*?<\/[|｜]{2}DSML[|｜]{2}[^>]*>/gi, '')
      .replace(/<[|｜]{2}DSML[|｜]{2}[^>]*>/gi, '')
      .replace(/<\/[|｜]{2}DSML[|｜]{2}[^>]*>/gi, '')
      .trim()

    const result: ParsedAssistantResponse = {
      cleanContent: cleanText,
      thinking,
      toolCalls,
      ...(invalidToolCalls.length > 0 ? { invalidToolCalls } : {}),
      ...(truncated ? { truncated: true, salvaged: toolCalls.length > 0 } : {}),
    }

    // If no tool calls were parsed, run diagnostics to assist autonomous recovery
    if (toolCalls.length === 0) {
      const diag = diagnoseFailure(rawText)
      result.diagnostic = diag
      result.formatError = diag.message
    }

    return result
  }

  /**
   * Format tool result into standard Markdown format for the next turn.
   */
  static formatToolResult(result: ToolResult): string {
    const statusText = result.isError ? 'Error' : 'Success'
    const code = result.exitCode ?? (result.isError ? 1 : 0)
    const lines = [
      `### Tool Result: \`${result.name}\``,
      `- **Status**: ${statusText}`,
      `- **Exit Code**: ${code}`,
    ]
    if (result.errorCode) lines.push(`- **Error Code**: ${result.errorCode}`)
    if (result.truncated) {
      lines.push('- **Note**: output was truncated; narrow the next query or read a smaller range.')
    }
    if (result.hint) lines.push(`- **Hint**: ${result.hint}`)
    if (result.nextAllowed?.length) {
      lines.push(`- **Allowed Next Tools**: ${result.nextAllowed.join(', ')}`)
    }
    if (result.diffPreview) lines.push(`\n#### Diff:\n\`\`\`diff\n${result.diffPreview}\n\`\`\``)
    lines.push('\n#### Output:', result.output)
    return lines.join('\n')
  }

  /**
   * Run structural diagnostics on unparseable or rejected raw response text.
   */
  static diagnoseFailure(rawText: string): ToolCallDiagnostic {
    return diagnoseFailure(rawText)
  }
}
