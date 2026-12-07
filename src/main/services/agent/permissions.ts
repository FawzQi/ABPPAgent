import type { ToolCall, CustomToolsConfig } from '@shared/types'
import { DEFAULT_CUSTOM_TOOLS_CONFIG } from '@shared/types'
import { isMutatingTool, isReadOnlyCommand } from './tool-policy'

export interface PermissionCheckResult {
  requiresApproval: boolean
  isDangerous: boolean
  isDisabled?: boolean
  reason?: string
}

const DESTRUCTIVE_COMMAND_PATTERNS = [
  /\brm\s+-[rf]{1,2}\s+(\*|\.|\/|~|\$HOME|\.\.)/i,
  /\bgit\s+clean\s+-[fdx]{2,4}\b/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  /\bshutdown\b/i,
  /\breboot\b/i,
  /\b:(){:|:&};:\b/, // fork bomb
  /\bgit\s+reset\s+--hard\b/i,
]

export class PermissionGateway {
  /**
   * Check if a tool call requires user confirmation before execution or if it's disabled.
   */
  static evaluate(
    toolCall: ToolCall,
    autoApproveMode: boolean = false,
    customTools: CustomToolsConfig = DEFAULT_CUSTOM_TOOLS_CONFIG,
    isPlanMode: boolean = false
  ): PermissionCheckResult {
    const { name, arguments: args } = toolCall

    // 0. Plan Mode restrictions (Read-only research phase)
    if (isPlanMode) {
      if (isMutatingTool(name)) {
        return {
          requiresApproval: false,
          isDangerous: false,
          isDisabled: true,
          reason: 'Plan Mode Active: File mutations are disabled during planning. Outline your plan and invoke finish or ask_user.',
        }
      }
      if (name === 'run_command' && !isReadOnlyCommand(String(args.CommandLine || ''))) {
        return {
          requiresApproval: false,
          isDangerous: false,
          isDisabled: true,
          reason: 'Plan Mode Active: only read-only shell commands are allowed (git status/diff/log, ls, cat, grep, rg, wc, head, tail, find without -delete).',
        }
      }
    }

    // 1. Tool enablement checks
    if (name === 'run_command' && !customTools.enableRunCommand) {
      return { requiresApproval: false, isDangerous: false, isDisabled: true, reason: 'Terminal command execution is disabled.' }
    }
    if ((name === 'write_file' || name === 'replace_file_content') && !customTools.enableFileMutation) {
      return { requiresApproval: false, isDangerous: false, isDisabled: true, reason: 'File mutation tools are disabled.' }
    }
    if ((name === 'read_file_full' || name === 'copy_file_to_chat') && !customTools.enableFullFile) {
      return { requiresApproval: false, isDangerous: false, isDisabled: true, reason: 'Full file inspection tools are disabled.' }
    }
    if ((name === 'gitnexus_query' || name === 'gitnexus_context') && !customTools.enableGitnexus) {
      return { requiresApproval: false, isDangerous: false, isDisabled: true, reason: 'GitNexus tools are disabled.' }
    }
    if (name === 'grep_search' && !customTools.enableGrep) {
      return { requiresApproval: false, isDangerous: false, isDisabled: true, reason: 'Grep search tool is disabled.' }
    }
    if (name === 'read_skill' && customTools.enableSkills === false) {
      return { requiresApproval: false, isDangerous: false, isDisabled: true, reason: 'Skills integration is disabled in Custom Tools settings.' }
    }

    // 2. Safe read-only operations
    if (
      name === 'read_file' ||
      name === 'read_file_full' ||
      name === 'copy_file_to_chat' ||
      name === 'list_directory' ||
      name === 'gitnexus_query' ||
      name === 'gitnexus_context' ||
      name === 'grep_search' ||
      name === 'read_skill' ||
      name === 'check_capabilities'
    ) {
      return { requiresApproval: false, isDangerous: false }
    }

    // 3. Interactive user inputs
    if (name === 'ask_user') {
      return { requiresApproval: false, isDangerous: false }
    }

    // 4. Command execution checks
    if (name === 'run_command') {
      const command = (args.CommandLine || '').trim()
      const isDangerous = DESTRUCTIVE_COMMAND_PATTERNS.some((pattern) => pattern.test(command))

      if (isDangerous) {
        return {
          requiresApproval: true,
          isDangerous: true,
          reason: 'Command matches potentially catastrophic pattern and must be confirmed.',
        }
      }

      if (autoApproveMode) {
        return { requiresApproval: false, isDangerous: false }
      }

      return {
        requiresApproval: true,
        isDangerous: false,
        reason: 'Shell commands require approval by default in interactive mode.',
      }
    }

    // 5. File mutation operations
    if (name === 'write_file' || name === 'replace_file_content') {
      if (autoApproveMode) {
        return { requiresApproval: false, isDangerous: false }
      }
      return {
        requiresApproval: true,
        isDangerous: false,
        reason: 'File modifications require approval before applying to disk.',
      }
    }

    // Default: require confirmation for unknown tools
    return {
      requiresApproval: !autoApproveMode,
      isDangerous: false,
      reason: `Tool '${name}' requires approval.`,
    }
  }
}
