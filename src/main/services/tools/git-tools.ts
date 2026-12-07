import type { ToolResult } from '@shared/types'
import { runGit } from '../git/git-service'

function result(toolCallId: string, name: string, output: string, ok: boolean): ToolResult {
  return { toolCallId, name, output, isError: !ok }
}

export const GitTools = {
  async status(toolCallId: string, cwd: string): Promise<ToolResult> {
    const res = await runGit(cwd, ['status', '--porcelain=v1', '--branch'])
    return result(toolCallId, 'git_status', res.ok ? res.stdout || '(clean)' : res.stderr, res.ok)
  },

  async diff(
    toolCallId: string,
    cwd: string,
    targetPath?: string,
    staged?: boolean,
  ): Promise<ToolResult> {
    const args = ['diff', '--no-color']
    if (staged) args.push('--cached')
    if (targetPath) args.push('--', targetPath)
    const res = await runGit(cwd, args)
    return result(
      toolCallId,
      'git_diff',
      res.ok ? res.stdout || '(no changes)' : res.stderr,
      res.ok,
    )
  },

  async commit(
    toolCallId: string,
    cwd: string,
    message: string,
    files?: string[],
  ): Promise<ToolResult> {
    if (!message.trim()) {
      return result(toolCallId, 'git_commit', 'Error: commit message is required.', false)
    }
    if (Array.isArray(files) && files.length) {
      const add = await runGit(cwd, ['add', '--', ...files])
      if (!add.ok) return result(toolCallId, 'git_commit', add.stderr, false)
    } else {
      const add = await runGit(cwd, ['add', '-A'])
      if (!add.ok) return result(toolCallId, 'git_commit', add.stderr, false)
    }
    const commit = await runGit(cwd, ['commit', '-m', message])
    return result(
      toolCallId,
      'git_commit',
      commit.ok ? commit.stdout || 'Committed.' : commit.stderr,
      commit.ok,
    )
  },
}
