/**
 * Run budgets enforced by the agent loop.
 *
 * These live in their own module (instead of `orchestrator.ts`) so tests and
 * other services can import the limits without pulling in the whole
 * orchestrator graph. `orchestrator.ts` re-exports them for backwards
 * compatibility with existing imports.
 */
export const MAX_AGENT_TURNS = 80
export const MAX_AGENT_TOOL_CALLS = 200
export const MAX_TOOL_RESULT_CHARS = 24_000
export const MAX_NON_FILE_RESULT_CHARS = 2_000
export const MAX_TURN_RESULTS_CHARS = 80_000
export const MAX_AGENT_RUN_MS = 30 * 60 * 1000
