import type { WebChatTargetId } from '@shared/types'

interface ProviderHealth {
  consecutiveFailures: number
  backoffUntil: number
  lastError?: string
}

const health = new Map<string, ProviderHealth>()
const BASE_BACKOFF_MS = 1_000
const MAX_BACKOFF_MS = 60_000

function entry(targetId: WebChatTargetId): ProviderHealth {
  const existing = health.get(targetId)
  if (existing) return existing
  const created: ProviderHealth = { consecutiveFailures: 0, backoffUntil: 0 }
  health.set(targetId, created)
  return created
}

/** Mark a transport failure and open an exponential backoff window. */
export function recordProviderFailure(targetId: WebChatTargetId, error?: string): ProviderHealth {
  const provider = entry(targetId)
  provider.consecutiveFailures += 1
  const delay = Math.min(
    MAX_BACKOFF_MS,
    BASE_BACKOFF_MS * 2 ** (provider.consecutiveFailures - 1),
  )
  provider.backoffUntil = Date.now() + delay
  provider.lastError = error
  return provider
}

export function recordProviderSuccess(targetId: WebChatTargetId): void {
  const provider = entry(targetId)
  provider.consecutiveFailures = 0
  provider.backoffUntil = 0
  provider.lastError = undefined
}

export function providerBackoffRemaining(targetId: WebChatTargetId, now = Date.now()): number {
  return Math.max(0, entry(targetId).backoffUntil - now)
}

export function isProviderAvailable(targetId: WebChatTargetId, now = Date.now()): boolean {
  return providerBackoffRemaining(targetId, now) === 0
}

export function getProviderHealth(targetId: WebChatTargetId): ProviderHealth {
  return { ...entry(targetId) }
}

/**
 * Choose the next healthy fallback provider. `attempted` prevents ping-ponging
 * between two failing providers within one run.
 */
export function pickFallbackTarget(
  current: WebChatTargetId,
  fallbackTargets: WebChatTargetId[] | undefined,
  attempted: Set<WebChatTargetId>,
  now = Date.now(),
): WebChatTargetId | undefined {
  if (!fallbackTargets?.length) return undefined
  return fallbackTargets.find(
    (target) =>
      target !== current && !attempted.has(target) && isProviderAvailable(target, now),
  )
}

export function resetProviderHealth(): void {
  health.clear()
}
