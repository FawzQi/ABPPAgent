---
type: object
cluster: ipc-ui
universe: live
status: verified
verified_date: 2026-12-10
verified_commit: 8b620d9
entity: src/shared/ipc-channels.ts
---

# IPC Bridge (5-File Sync Contract)

Typed Electron IPC boundary (`IPC_CHANNELS`, `AgentApi`, preload bridge, `ipcMain.handle`, and `window.agentApi` types) isolating the React renderer from Node/Electron APIs.

## Why this shape

Renderer never imports Electron directly; keeping channel constants, DTO types, preload invoke/event wrappers, and main handlers synchronized across 5 files makes `npm run typecheck` catch drift at compile time.

## Shape

Four files that must change together (`src/preload/index.d.ts` re-exports `AgentApi` automatically):
1. `src/shared/ipc-channels.ts:1` (`IPC_CHANNELS`)
2. `src/shared/types.ts` (`AgentApi` + shared domain types)
3. `src/preload/index.ts` (`contextBridge.exposeInMainWorld('agentApi', ...)`)
4. `src/main/ipc.ts:39` (`registerIpcHandlers`)
5. `src/preload/index.d.ts` (`Window.agentApi` global binding)

Citations: `src/shared/ipc-channels.ts:1`, `src/main/ipc.ts:39`

## Connected to

- **owns:** IPC channel names, invoke/event signatures.
- **owned-by:** Electron main + preload + renderer boundary.
- **joins:** [orchestrator.md](../runtime/orchestrator.md), [web-chat-service.md](../webchat/web-chat-service.md), [session-repository.md](session-repository.md), renderer stores (`src/renderer/src/stores/`).
- **looks-like-but-is-not:** `ToolCall` / `ToolResult` internal agent schemas (those travel *over* IPC inside `TimelineItem`, not as IPC channels).

## If you change this

- **Hits:** all 5 IPC files, `src/renderer/src/stores/**`, `npm run typecheck` (both `tsconfig.node.json` and `tsconfig.json`), `npm run build`.
- **Does not hit:** `local-decoder.ts`, `mitm-coordinator.ts`, or `prompt-delivery.ts`.

## Surfaces

| Surface | Role |
| :--- | :--- |
| Main process (`src/main/ipc.ts`) | registers handlers & broadcasts timeline/session/terminal updates |
| Preload (`src/preload/index.ts`) | bridges `window.agentApi` |
| Renderer (`src/renderer/src/**`) | consumes `window.agentApi` |

## See

- Source: [src/shared/ipc-channels.ts](../../../src/shared/ipc-channels.ts)
- Source: [src/main/ipc.ts](../../../src/main/ipc.ts)
- Rules: [_shared/conventions.md](../../../_shared/conventions.md)
