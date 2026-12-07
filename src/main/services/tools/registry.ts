import type { CustomToolsConfig } from '@shared/types'
import { DEFAULT_CUSTOM_TOOLS_CONFIG } from '@shared/types'

export type ToolClass = 'read' | 'write' | 'execute' | 'control'

export interface ToolParamDefinition {
  /** Canonical PascalCase parameter name. */
  name: string
  type: string
  required?: boolean
  description: string
}

export interface ToolDefinition {
  name: string
  description: string
  params: ToolParamDefinition[]
  /** Canonical path-bearing parameters validated against the workspace. */
  pathArgs: string[]
  /** Mutates the workspace (files, git history, or long-running processes). */
  mutating: boolean
  toolClass: ToolClass
  /** Optional capability gate. Omitted means always available. */
  enabledBy?: keyof CustomToolsConfig
}

/**
 * Single source of truth for tool metadata.
 *
 * The prompt menu, parser required-parameter table, workspace path validation,
 * and permission classification are all derived from this registry. Adding a
 * tool here plus a dispatch branch is the whole integration.
 */
export const TOOL_REGISTRY: ToolDefinition[] = [
  {
    name: 'run_command',
    description: 'Executes a terminal command in the workspace shell.',
    params: [
      { name: 'CommandLine', type: 'string', required: true, description: 'command to execute' },
      { name: 'Cwd', type: 'string', description: 'optional working directory relative or absolute' },
    ],
    pathArgs: ['Cwd'],
    mutating: false,
    toolClass: 'execute',
    enabledBy: 'enableRunCommand',
  },
  {
    name: 'read_file',
    description: 'Reads file contents with 1-indexed line numbers.',
    params: [
      { name: 'AbsolutePath', type: 'string', required: true, description: 'path to file' },
      { name: 'StartLine', type: 'number', description: '1-indexed starting line' },
      { name: 'EndLine', type: 'number', description: '1-indexed ending line' },
      { name: 'Outline', type: 'boolean', description: 'return a symbol outline instead of full contents' },
    ],
    pathArgs: ['AbsolutePath'],
    mutating: false,
    toolClass: 'read',
  },
  {
    name: 'read_file_full',
    description:
      'Reads an entire file without pagination or line numbers. Useful for reading complete small/medium files.',
    params: [{ name: 'AbsolutePath', type: 'string', required: true, description: 'path to file' }],
    pathArgs: ['AbsolutePath'],
    mutating: false,
    toolClass: 'read',
    enabledBy: 'enableFullFile',
  },
  {
    name: 'copy_file_to_chat',
    description:
      'Copies an entire file to the conversation context and clipboard so you and the user can see and work with the full unabridged file.',
    params: [{ name: 'AbsolutePath', type: 'string', required: true, description: 'path to file' }],
    pathArgs: ['AbsolutePath'],
    mutating: false,
    toolClass: 'read',
    enabledBy: 'enableFullFile',
  },
  {
    name: 'write_file',
    description:
      'Writes full content to a file (creates parent directories automatically). An existing file must be read first; pass "Overwrite": true only when a full overwrite is genuinely intended.',
    params: [
      { name: 'TargetFile', type: 'string', required: true, description: 'path to file' },
      { name: 'CodeContent', type: 'string', required: true, description: 'complete file content' },
      {
        name: 'Overwrite',
        type: 'boolean',
        description: 'default false; explicit true for existing files',
      },
    ],
    pathArgs: ['TargetFile'],
    mutating: true,
    toolClass: 'write',
    enabledBy: 'enableFileMutation',
  },
  {
    name: 'replace_file_content',
    description: 'Surgically replaces a specific block of text in an existing file.',
    params: [
      { name: 'TargetFile', type: 'string', required: true, description: 'path to file' },
      { name: 'TargetContent', type: 'string', required: true, description: 'exact lines of code to replace' },
      { name: 'ReplacementContent', type: 'string', required: true, description: 'new replacement lines of code' },
      {
        name: 'Occurrence',
        type: 'number',
        description: '1-based match when TargetContent appears more than once',
      },
    ],
    pathArgs: ['TargetFile'],
    mutating: true,
    toolClass: 'write',
    enabledBy: 'enableFileMutation',
  },
  {
    name: 'apply_patch',
    description:
      'Applies multiple hunks to one file atomically. Every hunk must match or nothing is written. Prefer this over repeated replace_file_content calls.',
    params: [
      { name: 'TargetFile', type: 'string', required: true, description: 'path to file' },
      {
        name: 'Edits',
        type: 'array',
        required: true,
        description: 'array of { TargetContent, ReplacementContent, Occurrence? } hunks',
      },
    ],
    pathArgs: ['TargetFile'],
    mutating: true,
    toolClass: 'write',
    enabledBy: 'enableFileMutation',
  },
  {
    name: 'multi_edit',
    description:
      'Applies hunks across multiple files atomically. If any hunk fails to match, no file is written.',
    params: [
      {
        name: 'Edits',
        type: 'array',
        required: true,
        description: 'array of { TargetFile, TargetContent, ReplacementContent, Occurrence? }',
      },
    ],
    pathArgs: [],
    mutating: true,
    toolClass: 'write',
    enabledBy: 'enableFileMutation',
  },
  {
    name: 'move_file',
    description: 'Moves or renames a file inside the workspace.',
    params: [
      { name: 'SourcePath', type: 'string', required: true, description: 'current path' },
      { name: 'TargetPath', type: 'string', required: true, description: 'new path' },
    ],
    pathArgs: ['SourcePath', 'TargetPath'],
    mutating: true,
    toolClass: 'write',
    enabledBy: 'enableFileMutation',
  },
  {
    name: 'delete_file',
    description: 'Deletes a file inside the workspace.',
    params: [{ name: 'TargetFile', type: 'string', required: true, description: 'path to delete' }],
    pathArgs: ['TargetFile'],
    mutating: true,
    toolClass: 'write',
    enabledBy: 'enableFileMutation',
  },
  {
    name: 'list_directory',
    description: 'Lists files and directories respecting .gitignore.',
    params: [
      { name: 'DirectoryPath', type: 'string', description: 'optional path to directory (defaults to workspace root)' },
      { name: 'Recursive', type: 'boolean', description: 'default false' },
      { name: 'Depth', type: 'number', description: 'max depth when recursive' },
    ],
    pathArgs: ['DirectoryPath'],
    mutating: false,
    toolClass: 'read',
  },
  {
    name: 'glob',
    description:
      'Finds files by glob pattern (supports **, *, ?, and {a,b}). Cheaper than recursive list_directory for locating files.',
    params: [
      { name: 'Pattern', type: 'string', required: true, description: 'e.g. src/**/*.ts' },
      { name: 'Path', type: 'string', description: 'optional subdirectory to search from' },
      { name: 'MaxResults', type: 'number', description: 'default 200' },
    ],
    pathArgs: ['Path'],
    mutating: false,
    toolClass: 'read',
  },
  {
    name: 'grep_search',
    description: 'Runs fast regex search (grep -rnE) across the repository or a specified subfolder.',
    params: [
      { name: 'Query', type: 'string', required: true, description: 'Regular expression or search string' },
      { name: 'Path', type: 'string', description: 'Optional relative subfolder or file to search in' },
      { name: 'Glob', type: 'string', description: 'Optional filename glob, e.g. *.ts' },
      { name: 'Context', type: 'number', description: 'Lines of context around each match' },
      { name: 'MaxResults', type: 'number', description: 'Cap on returned matches' },
    ],
    pathArgs: ['Path'],
    mutating: false,
    toolClass: 'read',
    enabledBy: 'enableGrep',
  },
  {
    name: 'git_status',
    description: 'Shows the working-tree status as porcelain output.',
    params: [{ name: 'Cwd', type: 'string', description: 'optional subdirectory' }],
    pathArgs: ['Cwd'],
    mutating: false,
    toolClass: 'read',
  },
  {
    name: 'git_diff',
    description: 'Shows unstaged or staged diff for a path or the whole repository.',
    params: [
      { name: 'Path', type: 'string', description: 'optional path to diff' },
      { name: 'Staged', type: 'boolean', description: 'diff the index instead of the working tree' },
      { name: 'Cwd', type: 'string', description: 'optional subdirectory' },
    ],
    pathArgs: ['Path', 'Cwd'],
    mutating: false,
    toolClass: 'read',
  },
  {
    name: 'git_commit',
    description: 'Stages the given files (or all changes) and creates a commit.',
    params: [
      { name: 'Message', type: 'string', required: true, description: 'commit message' },
      { name: 'Files', type: 'array', description: 'optional paths to stage; defaults to all changes' },
      { name: 'Cwd', type: 'string', description: 'optional subdirectory' },
    ],
    pathArgs: ['Files', 'Cwd'],
    mutating: true,
    toolClass: 'write',
  },
  {
    name: 'start_process',
    description:
      'Starts a long-running process (dev server, watcher) in the background and returns a process id.',
    params: [
      { name: 'CommandLine', type: 'string', required: true, description: 'command to run' },
      { name: 'Cwd', type: 'string', description: 'optional working directory' },
      { name: 'Name', type: 'string', description: 'optional label for the process' },
    ],
    pathArgs: ['Cwd'],
    mutating: true,
    toolClass: 'execute',
  },
  {
    name: 'read_process',
    description: 'Reads buffered output from a background process started with start_process.',
    params: [
      { name: 'ProcessId', type: 'string', required: true, description: 'id returned by start_process' },
      { name: 'TailLines', type: 'number', description: 'default 120' },
    ],
    pathArgs: [],
    mutating: false,
    toolClass: 'read',
  },
  {
    name: 'kill_process',
    description: 'Stops a background process started with start_process.',
    params: [{ name: 'ProcessId', type: 'string', required: true, description: 'id returned by start_process' }],
    pathArgs: [],
    mutating: true,
    toolClass: 'execute',
  },
  {
    name: 'todo_write',
    description:
      'Records or updates the structured todo list for this run. Use it to plan multi-step work and mark progress.',
    params: [
      {
        name: 'Todos',
        type: 'array',
        required: true,
        description: 'array of { text, status: "pending" | "in_progress" | "done" }',
      },
    ],
    pathArgs: [],
    mutating: false,
    toolClass: 'control',
  },
  {
    name: 'ask_user',
    description:
      'Asks the user a clarifying question or offers multiple choices when stuck or requiring architectural decisions.',
    params: [
      { name: 'Question', type: 'string', required: true, description: 'question to ask' },
      { name: 'Options', type: 'array', description: 'optional array of choice buttons' },
    ],
    pathArgs: [],
    mutating: false,
    toolClass: 'control',
  },
  {
    name: 'gitnexus_query',
    description: 'Performs semantic/symbol search using gitnexus indexing over the repository code graph.',
    params: [
      { name: 'Query', type: 'string', required: true, description: 'Search phrase, symbol name, or query' },
    ],
    pathArgs: [],
    mutating: false,
    toolClass: 'read',
    enabledBy: 'enableGitnexus',
  },
  {
    name: 'gitnexus_context',
    description: 'Retrieves code context and symbol relationships using gitnexus for a specific file or symbol.',
    params: [
      { name: 'Target', type: 'string', required: true, description: 'Symbol name or relative file path' },
    ],
    pathArgs: [],
    mutating: false,
    toolClass: 'read',
    enabledBy: 'enableGitnexus',
  },
  {
    name: 'read_skill',
    description: 'Reads the full instructions, guidelines, and workflows of an available skill by name.',
    params: [
      { name: 'Name', type: 'string', required: true, description: 'Name of the skill to read' },
    ],
    pathArgs: [],
    mutating: false,
    toolClass: 'read',
    enabledBy: 'enableSkills',
  },
  {
    name: 'check_capabilities',
    description:
      "Inspects the agent's active capabilities, workspace directory, available tools, and available skills.",
    params: [],
    pathArgs: [],
    mutating: false,
    toolClass: 'read',
  },
  {
    name: 'finish',
    description:
      "Declares the engineering task complete and verified. This is the ONLY way to complete a task. If you changed code, run the repository's test/typecheck/lint/build command before calling finish. If the repository has no verification command, state why in VerificationJustification.",
    params: [
      { name: 'summary', type: 'string', required: true, description: 'concise summary of what was implemented and verified' },
      {
        name: 'VerificationJustification',
        type: 'string',
        description: 'only when verification cannot be run',
      },
    ],
    pathArgs: [],
    mutating: false,
    toolClass: 'control',
  },
]

const BY_NAME = new Map(TOOL_REGISTRY.map((tool) => [tool.name, tool]))

export function getToolDefinition(name: string): ToolDefinition | undefined {
  return BY_NAME.get(name)
}

export function isToolEnabled(tool: ToolDefinition, customTools: CustomToolsConfig): boolean {
  if (!tool.enabledBy) return true
  return customTools[tool.enabledBy] !== false
}

export function getEnabledTools(
  customTools: CustomToolsConfig = DEFAULT_CUSTOM_TOOLS_CONFIG,
): ToolDefinition[] {
  return TOOL_REGISTRY.filter((tool) => isToolEnabled(tool, customTools))
}

/** Required parameters, single-sourced from the registry. */
export function registryRequiredParameters(name: string): string[] {
  const tool = BY_NAME.get(name)
  if (!tool) return []
  return tool.params.filter((param) => param.required).map((param) => param.name)
}

export function registryPathArgs(name: string): string[] {
  return BY_NAME.get(name)?.pathArgs ?? []
}

export function registryMutatingTools(): Set<string> {
  return new Set(TOOL_REGISTRY.filter((tool) => tool.mutating).map((tool) => tool.name))
}

/** Render the model-facing tool menu in the legacy numbered format. */
export function renderToolMenu(
  customTools: CustomToolsConfig = DEFAULT_CUSTOM_TOOLS_CONFIG,
): string[] {
  return getEnabledTools(customTools).map((tool, index) => {
    const lines = tool.params.map(
      (param) =>
        `  "${param.name}"${param.required ? '' : '?'}: ${param.type}, // ${param.description}`,
    )
    const parameterBlock = lines.length ? `Parameters:\n{\n${lines.join('\n')}\n}` : 'Parameters:\n{}'
    return `${index + 1}. ${tool.name}\n${tool.description}\n${parameterBlock}`
  })
}
