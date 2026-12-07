import { describe, it, expect, afterEach } from 'vitest'
import {
  appendRunLog,
  readRunLog,
  formatRunLog,
  clearRunLog,
  hashPrompt,
  getRunLogPath,
} from '../../src/main/services/agent/run-log'

const ids: string[] = []
function newId(): string {
  const id = `runlog_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  ids.push(id)
  return id
}

afterEach(() => {
  for (const id of ids.splice(0)) clearRunLog(id)
})

describe('run log', () => {
  it('writes and reads JSONL entries', () => {
    const id = newId()
    appendRunLog({
      ts: '2026-01-01T00:00:00.000Z',
      sessionId: id,
      turn: 1,
      event: 'response',
      promptChars: 100,
      promptHash: hashPrompt('hello'),
      rawChars: 42,
      toolCalls: ['read_file'],
      durationMs: 12,
    })
    appendRunLog({
      ts: '2026-01-01T00:00:01.000Z',
      sessionId: id,
      turn: 1,
      event: 'tools',
      results: [{ name: 'read_file', isError: false, outputChars: 10 }],
    })

    const entries = readRunLog(id)
    expect(entries).toHaveLength(2)
    expect(entries[0].toolCalls).toEqual(['read_file'])
    expect(entries[1].results?.[0].outputChars).toBe(10)
    expect(getRunLogPath(id)).toContain('runlog_')
  })

  it('formats a copyable trace', () => {
    const id = newId()
    appendRunLog({
      ts: 't',
      sessionId: id,
      turn: 2,
      event: 'response',
      promptChars: 5,
      promptHash: 'abc',
      toolCalls: ['finish'],
      truncated: true,
    })
    const trace = formatRunLog(id)
    expect(trace).toContain('#2 response')
    expect(trace).toContain('calls=[finish]')
    expect(trace).toContain('truncated')
  })

  it('returns an empty trace for an unknown session', () => {
    expect(readRunLog('missing_session')).toEqual([])
    expect(formatRunLog('missing_session')).toBe('')
  })

  it('hashes prompts deterministically without exposing content', () => {
    const a = hashPrompt('same prompt')
    const b = hashPrompt('same prompt')
    const c = hashPrompt('different')
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(a).not.toContain('same')
  })
})
