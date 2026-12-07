import { describe, it, expect } from 'vitest'
import type { RunState } from '../../src/shared/types'
import {
  estimateTokens,
  buildRunStateBlock,
  buildCompactToolMenu,
  compactObservations,
  buildResumeBlock,
} from '../../src/main/services/agent/context-builder'

const state = (over: Partial<RunState> = {}): RunState => ({
  sessionId: 's1',
  task: 'Implement retry',
  todo: [
    { text: 'write code', status: 'done' },
    { text: 'run tests', status: 'in_progress' },
  ],
  facts: ['uses vitest'],
  filesRead: [{ path: '/ws/a.ts', sha: 'abc' }],
  filesModified: ['/ws/b.ts'],
  commands: [{ command: 'npm test', exitCode: 1 }],
  openErrors: ['run_command: failed'],
  nextStep: 'fix the failing test',
  turn: 3,
  status: 'running',
  updatedAt: 1,
  ...over,
})

describe('context-builder', () => {
  it('estimates tokens from character count', () => {
    expect(estimateTokens('x'.repeat(400))).toBe(100)
  })

  it('builds an authoritative state block', () => {
    const block = buildRunStateBlock(state())
    expect(block).toContain('Run State (authoritative')
    expect(block).toContain('Implement retry')
    expect(block).toContain('[x] write code')
    expect(block).toContain('[~] run tests')
    expect(block).toContain('/ws/a.ts')
    expect(block).toContain('/ws/b.ts')
    expect(block).toContain('npm test (exit 1)')
    expect(block).toContain('fix the failing test')
  })

  it('builds a compact tool menu', () => {
    expect(buildCompactToolMenu(['1. read_file', '2. finish'])).toBe(
      '## Active Tools\n1. read_file\n2. finish',
    )
  })

  it('keeps the most recent observations within budget', () => {
    const observations = ['a'.repeat(60), 'b'.repeat(60), 'c'.repeat(60)]
    const compacted = compactObservations(observations, 130)
    expect(compacted).toContain('c'.repeat(60))
    expect(compacted).toContain('b'.repeat(60))
    expect(compacted).not.toContain('a'.repeat(60))
    expect(compacted.length).toBeLessThanOrEqual(130)
  })

  it('labels a resume block', () => {
    const block = buildResumeBlock(state())
    expect(block).toContain('Resuming Previous Run')
    expect(block).toContain('do not restart completed work')
  })
})
