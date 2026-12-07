import type { RunState } from '@shared/types'

/** Rough token estimate: ~4 characters per token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

/**
 * A compact, authoritative state block. This is what replaces the provider's
 * chat history as the source of truth across turns.
 */
export function buildRunStateBlock(state: RunState): string {
  const todo = state.todo
    .slice(0, 12)
    .map((item) => `- [${item.status === 'done' ? 'x' : item.status === 'in_progress' ? '~' : ' '}] ${item.text}`)
    .join('\n')
  const filesRead = state.filesRead.slice(-12).map((f) => `- ${f.path}`).join('\n')
  const filesModified = state.filesModified.slice(-12).map((f) => `- ${f}`).join('\n')
  const commands = state.commands.slice(-8).map((c) => `- ${c.command}${c.exitCode !== undefined ? ` (exit ${c.exitCode})` : ''}`).join('\n')
  const errors = state.openErrors.slice(-5).map((e) => `- ${e}`).join('\n')

  return [
    '## Run State (authoritative; do not contradict)',
    `- Task: ${state.task || '(not set)'}`,
    `- Turn: ${state.turn}`,
    todo ? `### Todo\n${todo}` : '',
    filesRead ? `### Files read\n${filesRead}` : '',
    filesModified ? `### Files modified\n${filesModified}` : '',
    commands ? `### Recent commands\n${commands}` : '',
    errors ? `### Open errors\n${errors}` : '',
    state.nextStep ? `- Next step: ${state.nextStep}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/** One-line tool catalogue used after turn 1 instead of repeating full schemas. */
export function buildCompactToolMenu(toolLines: string[]): string {
  return `## Active Tools\n${toolLines.join('\n')}`
}

/** Header block telling the model it is continuing a paused run. */
export function buildResumeBlock(state: RunState): string {
  return [
    '## Resuming Previous Run',
    'This session has durable state from an earlier paused run. Treat the state below as authoritative; do not restart completed work.',
    buildRunStateBlock(state),
  ].join('\n\n')
}

/**
 * Fit observations into a character budget by keeping the most recent results.
 * Older results are dropped entirely; the model can re-read files if needed.
 */
export function compactObservations(observations: string[], maxChars: number): string {
  if (!observations.length) return ''
  const kept: string[] = []
  let used = 0
  for (let i = observations.length - 1; i >= 0; i--) {
    const block = observations[i]
    if (used + block.length > maxChars && kept.length > 0) break
    const remaining = maxChars - used
    kept.unshift(block.length > remaining ? block.slice(0, remaining) : block)
    used += Math.min(block.length, remaining)
    if (used >= maxChars) break
  }
  return kept.join('\n\n')
}
