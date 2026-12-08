---
type: object
cluster: webchat
universe: live
status: verified
verified_date: 2026-12-08
verified_commit: 35ae1c8
entity: src/main/services/web-chat/web-chat-service.ts
---

# Web Chat Service & Provider Profiles

Public facade (`web-chat-service.ts`) and per-provider DOM selector registry (`profiles/index.ts`) automating consumer Web Chat tabs in hidden Electron `BrowserWindow`s without API keys.

## Why this shape

Separating provider-specific DOM selectors (`profiles/*.ts`) from shared window/status/delivery logic lets new web chat providers be added without rewriting prompt delivery or orchestrator code.

## Shape

- Registry: `WEB_CHAT_TARGETS` (`src/main/services/web-chat/web-chat-service.ts:58`) and `WEB_CHAT_PROFILES` (`src/main/services/web-chat/profiles/index.ts:17`) covering `deepseek`, `qwen`, `glm`, `chatgpt`, `gemini`.
- Lookup: `getWebChatProfile` (`src/main/services/web-chat/profiles/index.ts:25`).
- Session partition: hidden windows use `persist:AnythingButProPlan-webchat` (managed by `window-manager.ts`).

Citations: `src/main/services/web-chat/web-chat-service.ts:58`, `src/main/services/web-chat/profiles/index.ts:17`, `src/main/services/web-chat/profiles/index.ts:25`

## Connected to

- **owns:** provider list, window lifecycle facade (`openWebChat`, `closeAllWebChatWindows`).
- **owned-by:** Electron main process (`src/main/ipc.ts`, `orchestrator.ts`).
- **joins:** [prompt-delivery.md](prompt-delivery.md), [provider-health.md](provider-health.md).
- **looks-like-but-is-not:** [coordinator-client.md](../mitm/coordinator-client.md) (calls Gemini REST API / Ollama for MITM JSON, not browser DOM).

## If you change this

- **Hits:** `tests/unit/web-chat-profiles.test.ts`, `tests/unit/web-chat-scraping.test.ts`, `tests/unit/web-chat-subservices.test.ts`, `src/shared/types.ts` (`WebChatTargetId`), [processes/webchat-delivery.md](../../processes/webchat-delivery.md).
- **Does not hit:** `local-decoder.ts` or `mitm-coordinator.ts`.

## Surfaces

| Surface | Role |
| :--- | :--- |
| `AgentOrchestrator.runLoop` | calls `sendToWebChat`, `cancelWebChat`, `scrapeWebChatResponse` |
| `src/main/ipc.ts` | exposes `openWebChat`, `listWebChatTargets`, status listeners to renderer |

## See

- Source: [src/main/services/web-chat/web-chat-service.ts](../../../src/main/services/web-chat/web-chat-service.ts)
- Source: [src/main/services/web-chat/profiles/index.ts](../../../src/main/services/web-chat/profiles/index.ts)
