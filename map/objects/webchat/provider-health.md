---
type: object
cluster: webchat
universe: live
status: verified
verified_date: 2026-12-08
verified_commit: 35ae1c8
entity: src/main/services/agent/provider-health.ts
---

# Provider Health & Fallback Selector

Tracks per-provider failure backoffs and selects the next healthy fallback Web Chat target when a turn fails with a non-intervention diagnostic (`provider-health.ts`).

## Why this shape

Keeps provider backoff state separate from `AgentOrchestrator` so a failing web chat provider is bypassed across turns without ping-ponging back to already-attempted targets.

## Shape

- Failure/success tracking: `recordProviderFailure` (`:22`), `recordProviderSuccess` (`:34`), `providerBackoffRemaining` (`:41`), `isProviderAvailable` (`:45`), `getProviderHealth` (`:49`).
- Fallback selection: `pickFallbackTarget(current, fallbackTargets, attemptedTargets)` (`:57`).

Citations: `src/main/services/agent/provider-health.ts:22-57`

## Connected to

- **owns:** in-memory provider health map and backoff timers.
- **owned-by:** [orchestrator.md](../runtime/orchestrator.md).
- **joins:** [web-chat-service.md](web-chat-service.md), [run-state.md](../runtime/run-state.md) (resumed via `buildResumeBlock` on switch).
- **looks-like-but-is-not:** Gemini round-robin in [coordinator-client.md](../mitm/coordinator-client.md) (that is for MITM API calls, not Web Chat DOM providers).

## If you change this

- **Hits:** `tests/unit/provider-health.test.ts`, `orchestrator.ts` fallback branch (`:749`–`:785`), [processes/webchat-delivery.md](../../processes/webchat-delivery.md).
- **Does not hit:** `prompt-delivery.ts` DOM scripts or `local-decoder.ts`.

## Surfaces

| Surface | Role |
| :--- | :--- |
| `AgentOrchestrator.runLoop` | records success/failure and selects fallback target |

## See

- Source: [src/main/services/agent/provider-health.ts](../../../src/main/services/agent/provider-health.ts)
