import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../../src/main/services/web-chat/web-chat-service', () => ({
  sendToWebChat: vi.fn(),
  cancelWebChat: vi.fn(),
  clickContinueInWebChat: vi.fn(),
  scrapeWebChatResponse: vi.fn(),
}))

import { sendToWebChat } from '../../src/main/services/web-chat/web-chat-service'
import { AgentOrchestrator } from '../../src/main/services/agent/orchestrator'
import { SessionRepository } from '../../src/main/services/db/repository'
import { clearRunState } from '../../src/main/services/agent/run-state'
import type { Session, TimelineItem } from '../../src/shared/types'
import { DEFAULT_AGENT_DELAYS_CONFIG, DEFAULT_CUSTOM_TOOLS_CONFIG } from '../../src/shared/types'

const FINISH = '{"tool_call_name":"finish","parameter":{"summary":"done"}}'

function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const tick = () => {
      if (predicate()) return resolve()
      if (Date.now() - start > timeoutMs) return reject(new Error('timed out'))
      setTimeout(tick, 10)
    }
    tick()
  })
}

describe('steering and message queue', () => {
  let session: Session
  let timeline: TimelineItem[]

  beforeEach(() => {
    timeline = []
    session = {
      id: `steering_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: 'Steering',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'deepseek',
      workspacePath: process.cwd(),
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG, enableSkills: false },
      status: 'idle',
    }
    vi.spyOn(SessionRepository, 'getSessionById').mockReturnValue(session)
    vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => {
      const index = timeline.findIndex((entry) => entry.id === item.id)
      if (index >= 0) timeline[index] = item
      else timeline.push(item)
    })
    vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})
    vi.spyOn(SessionRepository, 'recordModifiedFile').mockImplementation(() => {})
    vi.spyOn(SessionRepository, 'getModifiedFiles').mockReturnValue([])
  })

  afterEach(() => {
    clearRunState(session.id)
    vi.restoreAllMocks()
  })

  it('queues a follow-up message instead of dropping it', async () => {
    let calls = 0
    let releaseFirst: (() => void) | null = null
    vi.mocked(sendToWebChat).mockImplementation(async () => {
      calls++
      if (calls === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
      }
      return { ok: true, text: FINISH }
    })

    const first = AgentOrchestrator.handleUserMessage(session.id, 'first task')
    await waitFor(() => calls === 1)
    expect(releaseFirst).toBeTruthy()

    await AgentOrchestrator.handleUserMessage(session.id, 'second task')
    expect(AgentOrchestrator.getQueuedMessageCount(session.id)).toBe(1)
    expect(timeline.some((item) => item.content?.includes('Queued'))).toBe(true)

    releaseFirst!()
    await first
    await waitFor(() => calls === 2)
    await waitFor(() => session.status === 'idle' && AgentOrchestrator.getQueuedMessageCount(session.id) === 0)

    const userMessages = timeline.filter((item) => item.role === 'user').map((item) => item.content)
    expect(userMessages).toContain('first task')
    expect(userMessages).toContain('second task')
  })

  it('can interrupt the active run and queue the instruction', async () => {
    let calls = 0
    vi.mocked(sendToWebChat).mockImplementation(async (_target, _prompt, _delay, _min, _max, signal) => {
      calls++
      if (calls === 1) {
        // Simulate a long-running provider call that observes the abort signal.
        await new Promise<void>((resolve) => {
          if (signal?.aborted) return resolve()
          signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        return { ok: false, text: '', diagnostic: 'transport' as const, error: 'aborted' }
      }
      return { ok: true, text: FINISH }
    })

    const first = AgentOrchestrator.handleUserMessage(session.id, 'long task')
    await waitFor(() => calls === 1)

    await AgentOrchestrator.handleUserMessage(session.id, 'new direction', { interrupt: true })
    expect(AgentOrchestrator.getQueuedMessageCount(session.id)).toBe(1)

    await first
    await waitFor(() => calls === 2)
    await waitFor(() => AgentOrchestrator.getQueuedMessageCount(session.id) === 0)

    const userMessages = timeline.filter((item) => item.role === 'user').map((item) => item.content)
    expect(userMessages).toContain('new direction')
  })
})
