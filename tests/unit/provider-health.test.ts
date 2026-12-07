import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  recordProviderFailure,
  recordProviderSuccess,
  providerBackoffRemaining,
  isProviderAvailable,
  pickFallbackTarget,
  getProviderHealth,
  resetProviderHealth,
} from '../../src/main/services/agent/provider-health'

describe('provider health', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    resetProviderHealth()
  })

  afterEach(() => {
    vi.useRealTimers()
    resetProviderHealth()
  })

  it('applies exponential backoff and resets on success', () => {
    recordProviderFailure('deepseek', 'busy')
    expect(isProviderAvailable('deepseek')).toBe(false)
    expect(providerBackoffRemaining('deepseek')).toBe(1_000)

    recordProviderFailure('deepseek', 'busy again')
    expect(providerBackoffRemaining('deepseek')).toBe(2_000)
    expect(getProviderHealth('deepseek').consecutiveFailures).toBe(2)

    recordProviderSuccess('deepseek')
    expect(isProviderAvailable('deepseek')).toBe(true)
    expect(getProviderHealth('deepseek').consecutiveFailures).toBe(0)
  })

  it('caps the backoff window', () => {
    for (let i = 0; i < 10; i++) recordProviderFailure('qwen')
    expect(providerBackoffRemaining('qwen')).toBe(60_000)
  })

  it('becomes available again after the window elapses', () => {
    recordProviderFailure('glm')
    vi.advanceTimersByTime(1_001)
    expect(isProviderAvailable('glm')).toBe(true)
  })

  it('skips current, attempted, and unhealthy fallbacks', () => {
    recordProviderFailure('glm')
    const attempted = new Set<'deepseek' | 'qwen' | 'glm'>()
    expect(pickFallbackTarget('deepseek', ['deepseek', 'glm', 'qwen'], attempted)).toBe('qwen')

    attempted.add('qwen')
    expect(pickFallbackTarget('deepseek', ['deepseek', 'glm', 'qwen'], attempted)).toBeUndefined()
  })

  it('returns undefined when no fallback list is configured', () => {
    expect(pickFallbackTarget('deepseek', undefined, new Set())).toBeUndefined()
  })
})
