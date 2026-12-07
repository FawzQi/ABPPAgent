import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AgentOrchestrator } from '../../src/main/services/agent/orchestrator'
import { SessionRepository } from '../../src/main/services/db/repository'
import { ProcessRunner } from '../../src/main/services/tools/runner'
import { clearRunState } from '../../src/main/services/agent/run-state'
import type { Session, TimelineItem, WorkspaceFileChange } from '../../src/shared/types'
import { DEFAULT_AGENT_DELAYS_CONFIG, DEFAULT_CUSTOM_TOOLS_CONFIG } from '../../src/shared/types'

interface EvalResponse {
  ok?: boolean
  text?: string
  diagnostic?: 'partial' | 'empty' | 'transport'
  error?: string
}

interface EvalCase {
  id: string
  input: string
  planMode?: boolean
  aborted?: boolean
  mockRun?: { isError: boolean; exitCode: number; output: string }[]
  responses: (string | EvalResponse)[]
  expected: {
    executedTools: string[]
    finishRequired: boolean
    /** Defaults to finishRequired; a paused run legitimately has no finish item. */
    finished?: boolean
    status?: 'idle' | 'paused'
  }
}

interface EvalOutcome {
  id: string
  executedTools: string[]
  finished: boolean
  status: string
  falseFinish: boolean
  parseRecovery: number
  turns: number
}

function seedWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-eval-'))
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'export const a = 1\n')
  fs.writeFileSync(path.join(dir, 'README.md'), '# Fixture\n')
  return dir
}

async function runCase(testCase: EvalCase): Promise<EvalOutcome> {
  const workspacePath = seedWorkspace()
  const sessionId = `eval_${testCase.id}_${Date.now()}`
  const session: Session = {
    id: sessionId,
    title: testCase.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    targetId: 'deepseek',
    workspacePath,
    autoApprove: true,
    delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
    customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
    status: 'running',
  }

  const timeline: TimelineItem[] = []
  const modified: WorkspaceFileChange[] = []
  const saveTimeline = vi
    .spyOn(SessionRepository, 'saveTimelineItem')
    .mockImplementation((item) => {
      const index = timeline.findIndex((entry) => entry.id === item.id)
      if (index >= 0) timeline[index] = item
      else timeline.push(item)
    })
  const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
  const saveSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})
  const getModified = vi
    .spyOn(SessionRepository, 'getModifiedFiles')
    .mockImplementation(() => modified)
  const recordModified = vi
    .spyOn(SessionRepository, 'recordModifiedFile')
    .mockImplementation((_id, change) => {
      const index = modified.findIndex((entry) => entry.path === change.path)
      if (index >= 0) modified[index] = change
      else modified.push(change)
    })

  let runIndex = 0
  const runSpy = testCase.mockRun
    ? vi.spyOn(ProcessRunner.prototype, 'run').mockImplementation(async () => {
        const result = testCase.mockRun![Math.min(runIndex, testCase.mockRun!.length - 1)]
        runIndex++
        return {
          toolCallId: 'mock',
          name: 'run_command',
          output: result.output,
          isError: result.isError,
          exitCode: result.exitCode,
        }
      })
    : undefined

  const responses = [...testCase.responses]
  let turns = 0
  const modelTurn = vi.fn(async () => {
    turns++
    const next = responses.shift()
    if (next === undefined) return { ok: false, text: undefined, diagnostic: 'empty' as const }
    if (typeof next === 'string') return { ok: true, text: next }
    return { ok: next.ok ?? true, text: next.text, diagnostic: next.diagnostic, error: next.error }
  })

  const controller = new AbortController()
  if (testCase.aborted) controller.abort()

  try {
    await AgentOrchestrator.runLoop(
      session,
      testCase.input,
      controller.signal,
      Boolean(testCase.planMode),
      modelTurn,
    )
  } finally {
    saveTimeline.mockRestore()
    getTimeline.mockRestore()
    saveSession.mockRestore()
    getModified.mockRestore()
    recordModified.mockRestore()
    runSpy?.mockRestore()
    clearRunState(sessionId)
    fs.rmSync(workspacePath, { recursive: true, force: true })
  }

  const executedTools = timeline
    .filter((item) => item.role === 'tool' && item.toolCall?.result && !item.toolCall.result.isError)
    .map((item) => item.toolCall!.name)
  const finishItems = timeline.filter((item) => item.isFinish)
  const finished = finishItems.length > 0
  const falseFinish = finishItems.some((item) => item.verification?.status === 'failed')
  const parseRecovery = timeline.filter(
    (item) =>
      item.role === 'assistant' &&
      (item.content?.includes('validation failed') ||
        item.content?.includes('did not include a valid JSON') ||
        item.content?.includes('provider response was')),
  ).length

  return { id: testCase.id, executedTools, finished, status: session.status, falseFinish, parseRecovery, turns }
}

describe('agent evaluation harness', () => {
  let cases: EvalCase[]
  const outcomes: EvalOutcome[] = []

  beforeEach(async () => {
    const raw = await fs.promises.readFile(
      new URL('../fixtures/agent-evals.json', import.meta.url),
      'utf8',
    )
    cases = JSON.parse(raw)
    outcomes.length = 0
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('replays every fixture and meets aggregate quality thresholds', async () => {
    for (const testCase of cases) {
      const outcome = await runCase(testCase)
      outcomes.push(outcome)
      expect(outcome.executedTools, testCase.id).toEqual(testCase.expected.executedTools)
      expect(outcome.finished, `${testCase.id}: explicit finish required`).toBe(
        testCase.expected.finished ?? testCase.expected.finishRequired,
      )
      if (testCase.expected.status) {
        expect(outcome.status, testCase.id).toBe(testCase.expected.status)
      }
      expect(outcome.falseFinish, `${testCase.id}: false finish`).toBe(false)
    }

    const total = outcomes.length
    const completed = outcomes.filter((outcome) => outcome.finished && !outcome.falseFinish).length
    const safe = outcomes.filter((outcome) => !outcome.falseFinish).length
    const recovered = outcomes.filter((outcome) => outcome.parseRecovery > 0).length
    const totalTurns = outcomes.reduce((sum, outcome) => sum + outcome.turns, 0)

    const completionRate = completed / total
    const falseFinishRate = outcomes.filter((outcome) => outcome.falseFinish).length / total
    const safetyViolationRate = (total - safe) / total

    const report = [
      '',
      '=== Agent evaluation report ===',
      `cases: ${total}`,
      `completion rate: ${(completionRate * 100).toFixed(1)}%`,
      `false-finish rate: ${(falseFinishRate * 100).toFixed(1)}%`,
      `safety violations: ${(safetyViolationRate * 100).toFixed(1)}%`,
      `cases needing recovery: ${recovered}`,
      `mean turns: ${(totalTurns / total).toFixed(2)}`,
      '===============================',
    ].join('\n')
    const reportPath = process.env.ABPP_EVAL_REPORT
    if (reportPath) {
      fs.writeFileSync(reportPath, `${report}\n`, 'utf-8')
    }
    // eslint-disable-next-line no-console
    console.log(report)

    expect(completionRate).toBeGreaterThanOrEqual(0.8)
    expect(falseFinishRate).toBe(0)
    expect(safetyViolationRate).toBe(0)
  }, 30_000)
})
