import { describe, it, expect, beforeEach } from 'vitest'
import {
  getClickTarget,
  getClickTargetsForTarget,
  setClickTarget,
  clearClickTarget,
  clearClickTargetsForTarget,
  _resetClickTargetsForTest,
} from '../../src/main/services/web-chat/click-targets'

describe('click-targets store', () => {
  beforeEach(() => {
    _resetClickTargetsForTest()
  })

  it('saves and reads coordinates per target + role', () => {
    setClickTarget('chatgpt', 'input', 10.4, 20.6)
    const saved = getClickTarget('chatgpt', 'input')
    expect(saved).not.toBeNull()
    expect(saved!.x).toBe(10)
    expect(saved!.y).toBe(21)
  })

  it('keeps roles independent per target', () => {
    setClickTarget('gemini', 'send', 5, 6)
    setClickTarget('gemini', 'copy', 7, 8)
    const all = getClickTargetsForTarget('gemini')
    expect(all.send).toBeDefined()
    expect(all.copy).toBeDefined()
    expect(all.input).toBeUndefined()
  })

  it('clears a single role and the whole target', () => {
    setClickTarget('chatgpt', 'input', 1, 1)
    setClickTarget('chatgpt', 'send', 2, 2)
    clearClickTarget('chatgpt', 'input')
    expect(getClickTarget('chatgpt', 'input')).toBeNull()
    expect(getClickTarget('chatgpt', 'send')).not.toBeNull()

    clearClickTargetsForTarget('chatgpt')
    expect(getClickTargetsForTarget('chatgpt')).toEqual({})
  })
})
