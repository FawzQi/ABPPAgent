import type { TimelineItem } from '@shared/types'

const VERIFICATION_COMMAND =
  /(?:^|[\s;&|])(?:npm|pnpm|yarn|bun)\s+(?:test|run\s+(?:test|tests|typecheck|type-check|lint|build|check|verify))\b|(?:^|[\s;&|])npx\s+(?:vitest|jest|tsc|eslint|prettier)\b|(?:^|[\s;&|])(?:vitest|jest|pytest|mypy|ruff|shellcheck|go\s+test|cargo\s+(?:test|check|clippy)|make\s+(?:test|check|lint|build)|tsc\s+--noEmit|python3?\s+-m\s+(?:py_compile|unittest)|(?:bash|sh)\s+-n|node\s+--check)\b/i

export function isVerificationCommand(command: string): boolean {
  return VERIFICATION_COMMAND.test(command)
}

export interface VerificationEvidence {
  status: 'passed' | 'failed' | 'not_run'
  summary: string
  commands: { command: string; isError: boolean; output: string }[]
  /** Bounded diff/status produced just before finish. */
  selfReview?: string
}

/**
 * Inspect recorded `run_command` results for a real test/typecheck/lint/build
 * command. `not_run` is never treated as a pass; the caller decides whether an
 * explicit justification is acceptable.
 */
export function inspectVerificationEvidence(items: TimelineItem[]): VerificationEvidence {
  const checks = items
    .filter(
      (item) =>
        item.role === 'tool' &&
        item.toolCall?.name === 'run_command' &&
        Boolean(item.toolCall.result),
    )
    .map((item) => ({
      command: String(item.toolCall?.args?.CommandLine ?? ''),
      result: item.toolCall!.result!,
    }))
    .filter(({ command }) => isVerificationCommand(command))
    .slice(-20)

  if (!checks.length) {
    return {
      status: 'not_run',
      summary: 'No test, typecheck, lint, or build command was recorded.',
      commands: [],
    }
  }

  const failed = checks.some(
    ({ result }) =>
      result.isError ||
      (result.exitCode !== undefined && result.exitCode !== 0) ||
      /\[typecheck: FAILED\]/i.test(result.output),
  )

  return {
    status: failed ? 'failed' : 'passed',
    summary: failed
      ? 'A verification command reported failure; inspect its tool result before treating the task as complete.'
      : `${checks.length} verification command(s) completed without a reported error.`,
    commands: checks.map(({ command, result }) => ({
      command,
      isError: Boolean(result.isError),
      output: result.output,
    })),
  }
}
