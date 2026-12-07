/**
 * Tool capability classification used by the permission gateway.
 *
 * Plan mode must be genuinely read-only: a conservative shell allowlist plus an
 * explicit mutation denial list. Anything not clearly read-only is treated as
 * mutating when plan mode is active.
 */

import { registryMutatingTools } from '../tools/registry'

export type ToolClass = 'read' | 'write' | 'execute'

const READ_ONLY_COMMAND =
  /^\s*(?:(?:git\s+(?:status|diff|log|show|branch|rev-parse|ls-files|grep|describe)|ls|pwd|cat|head|tail|wc|rg|grep|find|stat|file|tree|du|df|node\s+--version|npm\s+(?:ls|view|info)|npx\s+(?:tsc\s+--noEmit|vitest\s+--run)|tsc\s+--noEmit)\b)/i

const MUTATION_COMMAND =
  /(?:\brm\b|\bmv\b|\bcp\b|\bsed\s+-i\b|\bchmod\b|\bchown\b|\btruncate\b|\btee\b|>{1,2}|\bgit\s+(?:checkout|restore|clean|reset|commit|merge|rebase|apply|am|stash\s+(?:drop|clear)|add\s+-A)|\bnpm\s+(?:install|ci|publish|version)|\bpnpm\s+(?:add|install|remove)|\byarn\s+(?:add|install|remove)|\bbun\s+(?:add|install|remove)|\bmake\b|\bcargo\s+(?:build|run|install|fix)|\bgo\s+(?:build|run|generate|install)|\bpython[0-9.]*\b|\bnode\b|\bdocker\b|\bkubectl\b|\bkill\b|\bpkill\b|\bfind\b[^\n]*(?:-delete|-exec\s+rm)|\bgit\s+checkout\b)/i

const MUTATING_TOOLS = registryMutatingTools()

/** True only when the command is a recognised read-only inspection. */
export function isReadOnlyCommand(command: string): boolean {
  const trimmed = command.trim()
  if (!trimmed) return false
  if (MUTATION_COMMAND.test(trimmed)) return false
  return READ_ONLY_COMMAND.test(trimmed)
}

export function isMutatingTool(name: string): boolean {
  return MUTATING_TOOLS.has(name)
}

/** True when a command is allowed to run in plan mode. */
export function isPlanModeAllowedCommand(command: string): boolean {
  return isReadOnlyCommand(command)
}
