import { describe, it, expect } from 'vitest'
import { stripAnsi, truncateHeadTail } from '../../src/main/services/tools/text'

describe('text helpers', () => {
  it('strips ANSI escape sequences', () => {
    expect(stripAnsi('\u001b[31mred\u001b[0m')).toBe('red')
  })

  it('keeps the head and the tail when truncating', () => {
    const input = `FIRST-LINE\n${'x'.repeat(30_000)}\nERROR: boom at the end`
    const output = truncateHeadTail(input, 400)
    expect(output.length).toBeLessThanOrEqual(400)
    expect(output).toContain('FIRST-LINE')
    expect(output).toContain('ERROR: boom at the end')
    expect(output).toContain('Output truncated')
  })

  it('returns short text unchanged', () => {
    expect(truncateHeadTail('short', 100)).toBe('short')
  })
})
