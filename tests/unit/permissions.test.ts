import { describe, it, expect } from 'vitest'
import { PermissionGateway } from '../../src/main/services/agent/permissions'
import type { ToolCall } from '../../src/shared/types'

describe('PermissionGateway', () => {
  it('auto-approves read-only tools regardless of mode', () => {
    const readTool: ToolCall = {
      id: '1',
      name: 'read_file',
      arguments: { AbsolutePath: '/foo/bar.txt' },
    }
    const res = PermissionGateway.evaluate(readTool, false)
    expect(res.requiresApproval).toBe(false)
    expect(res.isDangerous).toBe(false)

    const checkCapTool: ToolCall = {
      id: '1b',
      name: 'check_capabilities',
      arguments: {},
    }
    const resCap = PermissionGateway.evaluate(checkCapTool, false)
    expect(resCap.requiresApproval).toBe(false)
    expect(resCap.isDangerous).toBe(false)
  })

  it('requires approval for run_command in interactive mode', () => {
    const cmdTool: ToolCall = {
      id: '2',
      name: 'run_command',
      arguments: { CommandLine: 'npm test' },
    }
    const res = PermissionGateway.evaluate(cmdTool, false)
    expect(res.requiresApproval).toBe(true)
    expect(res.isDangerous).toBe(false)
  })

  it('auto-approves normal commands in autoApprove mode', () => {
    const cmdTool: ToolCall = {
      id: '3',
      name: 'run_command',
      arguments: { CommandLine: 'npm test' },
    }
    const res = PermissionGateway.evaluate(cmdTool, true)
    expect(res.requiresApproval).toBe(false)
  })

  it('blocks or forces confirmation on destructive commands even in autoApprove mode', () => {
    const dangerousTool: ToolCall = {
      id: '4',
      name: 'run_command',
      arguments: { CommandLine: 'rm -rf /' },
    }
    const res = PermissionGateway.evaluate(dangerousTool, true)
    expect(res.requiresApproval).toBe(true)
    expect(res.isDangerous).toBe(true)

    const wildcardTool: ToolCall = {
      id: '4b',
      name: 'run_command',
      arguments: { CommandLine: 'rm -rf *' },
    }
    const resWildcard = PermissionGateway.evaluate(wildcardTool, true)
    expect(resWildcard.requiresApproval).toBe(true)
    expect(resWildcard.isDangerous).toBe(true)

    const gitCleanTool: ToolCall = {
      id: '4c',
      name: 'run_command',
      arguments: { CommandLine: 'git clean -fdx' },
    }
    const resGitClean = PermissionGateway.evaluate(gitCleanTool, true)
    expect(resGitClean.requiresApproval).toBe(true)
    expect(resGitClean.isDangerous).toBe(true)
  })

  it('marks tools as isDisabled when disabled in CustomToolsConfig', () => {
    const gitnexusTool: ToolCall = {
      id: '5',
      name: 'gitnexus_query',
      arguments: { Query: 'search' },
    }
    const res = PermissionGateway.evaluate(gitnexusTool, true, {
      enableGitnexus: false,
      enableGrep: true,
      enableFullFile: true,
      enableRunCommand: true,
      enableFileMutation: true,
    })
    expect(res.isDisabled).toBe(true)
  })

  it('marks full file tools as isDisabled when enableFullFile is false', () => {
    const fullFileTool: ToolCall = {
      id: '6',
      name: 'read_file_full',
      arguments: { AbsolutePath: '/foo/bar.txt' },
    }
    const res = PermissionGateway.evaluate(fullFileTool, true, {
      enableGitnexus: true,
      enableGrep: true,
      enableFullFile: false,
      enableRunCommand: true,
      enableFileMutation: true,
    })
    expect(res.isDisabled).toBe(true)
  })
})
