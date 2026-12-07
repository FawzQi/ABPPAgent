import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import type { ToolCall } from '@shared/types'
import { getRequiredParameters } from './parser'
import { isSensitivePath } from './sensitive'
import { TOOL_REGISTRY } from '../tools/registry'

/** Path-bearing parameters, per tool. Single-sourced from the tool registry. */
const PATH_ARGS_BY_TOOL: Record<string, readonly string[]> = Object.fromEntries(
  TOOL_REGISTRY.filter((tool) => tool.pathArgs.length > 0).map((tool) => [
    tool.name,
    tool.pathArgs,
  ]),
)

const READ_TOOLS = new Set(['read_file', 'read_file_full', 'copy_file_to_chat'])

function stripMarkdownLink(value: string): string {
  return value.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
}

/**
 * Resolve a path inside the workspace, following symlinks for the existing
 * portion. Returns an error when the resolved target escapes the real
 * workspace root.
 */
function resolveInsideWorkspace(
  workspace: string,
  value: string,
): { abs: string; error?: 'outside' | 'symlink-outside' } {
  const abs = path.resolve(workspace, value)
  const rel = path.relative(workspace, abs)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { abs, error: 'outside' }
  }

  try {
    const realWorkspace = fs.realpathSync.native(workspace)
    let probe = abs
    // Walk up to the nearest existing ancestor for new files.
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe)
      if (parent === probe) break
      probe = parent
    }
    const realProbe = fs.existsSync(probe) ? fs.realpathSync.native(probe) : probe
    const realRel = path.relative(realWorkspace, realProbe)
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      return { abs, error: 'symlink-outside' }
    }
  } catch {
    // If the workspace itself cannot be resolved (unusual), fall back to the
    // lexical containment check above.
  }

  return { abs }
}

/**
 * Tool gate: checks required args, strips markdown-link wrappers from path args,
 * rejects non-filesystem paths, workspace escapes, symlink escapes, sensitive
 * credential files, and options masquerading as arguments. Rewrites path args
 * to absolute. Returns an error string, or null when the call is valid.
 */
export function validateCall(call: ToolCall, workspace: string): string | null {
  const args = call.arguments ?? (call.arguments = {})
  const missing = getRequiredParameters(call.name).filter((k) => args[k] == null)
  if (missing.length) {
    return `Error: invalid_args: ${call.name} is missing ${missing.map((k) => `"${k}"`).join(', ')}.`
  }

  const validatePath = (
    raw: string,
    label: string,
  ): { abs?: string; error?: string } => {
    const p = stripMarkdownLink(raw)
    if (/https?:|`|\]\(/.test(p)) {
      return {
        error: `Error: invalid_path: "${raw}" is not a filesystem path. Use a plain path like "src/App.tsx" (no URLs or markdown).`,
      }
    }
    const resolved = resolveInsideWorkspace(workspace, p)
    if (resolved.error === 'outside') {
      return { error: `Error: invalid_path: "${raw}" is outside the workspace (${workspace}).` }
    }
    if (resolved.error === 'symlink-outside') {
      return { error: `Error: invalid_path: "${raw}" resolves outside the workspace through a symlink.` }
    }
    if (READ_TOOLS.has(call.name) && isSensitivePath(resolved.abs)) {
      return {
        error: `Error: sensitive_path: "${raw}" is a credential/secret file and cannot be read by the agent.`,
      }
    }
    return { abs: resolved.abs }
  }

  for (const key of PATH_ARGS_BY_TOOL[call.name] ?? []) {
    if (typeof args[key] === 'string') {
      const checked = validatePath(args[key], key)
      if (checked.error) return checked.error
      args[key] = checked.abs
    } else if (Array.isArray(args[key])) {
      const rewritten: string[] = []
      for (const value of args[key]) {
        if (typeof value !== 'string') continue
        const checked = validatePath(value, key)
        if (checked.error) return checked.error
        rewritten.push(checked.abs!)
      }
      args[key] = rewritten
    }
  }

  // multi_edit carries paths inside its Edits array.
  if (call.name === 'multi_edit' && Array.isArray(args.Edits)) {
    for (const edit of args.Edits) {
      if (!edit || typeof edit !== 'object') continue
      const raw = edit.TargetFile ?? edit.path ?? edit.file
      if (typeof raw !== 'string') {
        return 'Error: invalid_args: each multi_edit entry needs a "TargetFile".'
      }
      const checked = validatePath(raw, 'TargetFile')
      if (checked.error) return checked.error
      edit.TargetFile = checked.abs
      delete edit.path
      delete edit.file
    }
  }

  if (call.name === 'grep_search' && /^\s*-/.test(String(args.Query ?? ''))) {
    return 'Error: invalid_args: grep_search Query must not start with "-".'
  }

  return null
}

export function fileInfo(abs: string): { sha: string; bytes: number } | null {
  try {
    const buf = fs.readFileSync(abs)
    return { sha: createHash('sha256').update(buf).digest('hex').slice(0, 12), bytes: buf.length }
  } catch {
    return null
  }
}

// Per-session map of files whose full, current content the model already has.
const known = new Map<string, Map<string, { sha: string; rereads: number }>>()
const forFiles = (sessionId: string) => {
  let m = known.get(sessionId)
  if (!m) known.set(sessionId, (m = new Map()))
  return m
}

/** Record that the model has the current version of a file. */
export function recordRead(sessionId: string, abs: string): void {
  const info = fileInfo(abs)
  if (!info) return
  forFiles(sessionId).set(abs, { sha: info.sha, rereads: 0 })
}

/** True when the model has read the file and it has not changed since. */
export function hasReadCurrentVersion(sessionId: string, abs: string): boolean {
  const info = fileInfo(abs)
  if (!info) return false
  return forFiles(sessionId).get(abs)?.sha === info.sha
}

/** Forget a file (after we write it) so the next read is treated as fresh. */
export function forget(sessionId: string, abs: string): void {
  forFiles(sessionId).delete(abs)
}

/** Clear all state for a session when it is deleted. */
export function clearSessionState(sessionId: string): void {
  known.delete(sessionId)
}

/**
 * Decide whether a full read is redundant. First redundant reread: 'warn' (allowed).
 * Further ones: 'block'. Changed or never-seen files: 'ok'.
 */
export function checkReread(sessionId: string, abs: string): 'ok' | 'warn' | 'block' {
  const info = fileInfo(abs)
  if (!info) return 'ok'
  const files = forFiles(sessionId)
  const prev = files.get(abs)
  if (!prev || prev.sha !== info.sha) {
    files.set(abs, { sha: info.sha, rereads: 0 })
    return 'ok'
  }
  prev.rereads++
  return prev.rereads === 1 ? 'warn' : 'block'
}

/** Opt-in: run `tsc --noEmit` in the workspace and summarize. Empty string if no tsconfig. */
export function typecheck(workspace: string, env: NodeJS.ProcessEnv): Promise<string> {
  const tsc = path.join(workspace, 'node_modules/.bin/tsc')
  if (!fs.existsSync(path.join(workspace, 'tsconfig.json')) || !fs.existsSync(tsc)) return Promise.resolve('')
  return new Promise((resolve) => {
    execFile(tsc, ['--noEmit'], { cwd: workspace, env, timeout: 60_000, maxBuffer: 10_000_000 }, (err, stdout) => {
      if (!err) return resolve('[typecheck: passed]')
      const lines = String(stdout || err.message).split('\n').filter(Boolean).slice(0, 20)
      resolve(`[typecheck: FAILED]\n${lines.join('\n')}`)
    })
  })
}
