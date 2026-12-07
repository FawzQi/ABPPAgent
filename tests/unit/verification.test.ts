import { describe, it, expect } from 'vitest'
import {
  inspectVerificationEvidence,
  isVerificationCommand,
} from '../../src/main/services/agent/verification'
import type { TimelineItem } from '../../src/shared/types'

function runItem(command: string, isError = false, output = 'ok'): TimelineItem {
  return {
    id: `id-${command}`,
    sessionId: 's',
    role: 'tool',
    timestamp: 1,
    toolCall: {
      id: 'c',
      name: 'run_command',
      args: { CommandLine: command },
      status: 'auto_approved',
      result: { toolCallId: 'c', name: 'run_command', output, isError },
    },
  }
}

describe('isVerificationCommand', () => {
  it('recognises common verification commands', () => {
    for (const command of [
      'npm test',
      'npm run typecheck',
      'pnpm test',
      'npx vitest run',
      'pytest -q',
      'go test ./...',
      'cargo test',
      'make test',
      'tsc --noEmit',
      'python3 -m py_compile downloadPlaylist.py',
      'bash -n download-playlist.sh',
      'node --check index.js',
      'shellcheck script.sh',
    ]) {
      expect(isVerificationCommand(command), command).toBe(true)
    }
  })

  it('ignores non-verification commands', () => {
    for (const command of ['npm install', 'ls', 'git status', 'echo hello']) {
      expect(isVerificationCommand(command), command).toBe(false)
    }
  })
})

describe('inspectVerificationEvidence', () => {
  it('returns not_run when no check exists', () => {
    expect(inspectVerificationEvidence([]).status).toBe('not_run')
    expect(inspectVerificationEvidence([runItem('ls')]).status).toBe('not_run')
  })

  it('returns passed for a clean verification command', () => {
    expect(inspectVerificationEvidence([runItem('npx vitest run')]).status).toBe('passed')
  })

  it('returns failed when any verification command failed', () => {
    const evidence = inspectVerificationEvidence([
      runItem('npm run build', false),
      runItem('npm test', true, 'tests failed'),
    ])
    expect(evidence.status).toBe('failed')
    expect(evidence.commands).toHaveLength(2)
  })
})
