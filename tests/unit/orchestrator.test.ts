import { describe, it, expect, vi } from 'vitest'
import { ToolCallParser } from '../../src/main/services/agent/parser'
import { buildSystemPrompt } from '../../src/main/services/agent/prompt'
import {
  AgentDoubtDetector,
  AgentIntentDetector,
  AgentOrchestrator,
  MAX_AGENT_TURNS,
  MAX_AGENT_TOOL_CALLS,
  MAX_AGENT_RUN_MS,
  MAX_TOOL_RESULT_CHARS,
  truncateToolResult,
  waitForUser,
} from '../../src/main/services/agent/orchestrator'
import { SessionRepository } from '../../src/main/services/db/repository'
import type { Session } from '../../src/shared/types'
import { DEFAULT_AGENT_DELAYS_CONFIG, DEFAULT_CUSTOM_TOOLS_CONFIG } from '../../src/shared/types'
import { CustomToolsService } from '../../src/main/services/tools/custom-tools'
import { FilesystemTools } from '../../src/main/services/tools/filesystem'
import { ProcessRunner } from '../../src/main/services/tools/runner'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

describe('Agent Orchestration Flow', () => {
  it('builds minimal context-only prompt with workspace path and no role or format rules', () => {
    const prompt = buildSystemPrompt('/test/workspace')
    expect(prompt).toContain('Workspace: /test/workspace')
    expect(prompt).not.toContain('You are an expert')
    expect(prompt).not.toContain('"tool_call_name"')
  })

  it('correctly simulates multi-turn tool cycle', () => {
    // Turn 1 Assistant Response
    const turn1AssistantRaw = `<thought>
I need to check the configuration file to see what is missing.
</thought>
I will read the config.json file.
<tool_call name="read_file">
{
  "AbsolutePath": "config.json"
}
</tool_call>`

    const parsed1 = ToolCallParser.parse(turn1AssistantRaw)
    expect(parsed1.thinking?.content).toContain('check the configuration file')
    expect(parsed1.cleanContent).toBe('I will read the config.json file.')
    expect(parsed1.toolCalls.length).toBe(1)
    expect(parsed1.toolCalls[0].name).toBe('read_file')

    // Tool execution simulation
    const toolResult1 = {
      toolCallId: parsed1.toolCalls[0].id,
      name: parsed1.toolCalls[0].name,
      output: '1: { "port": 3000 }',
      exitCode: 0,
      isError: false,
    }

    const nextPromptMarkdown = ToolCallParser.formatToolResult(toolResult1)
    expect(nextPromptMarkdown).toContain('### Tool Result: `read_file`')
    expect(nextPromptMarkdown).toContain('port')

    // Turn 2 Assistant Response (final answer, no tools)
    const turn2AssistantRaw = `<thought>
The config specifies port 3000. Everything is properly set up.
</thought>
The configuration uses port 3000 and is complete.`

    const parsed2 = ToolCallParser.parse(turn2AssistantRaw)
    expect(parsed2.toolCalls.length).toBe(0)
    expect(parsed2.cleanContent).toContain('The configuration uses port 3000')
  })

  it('detects when agent falsely doubts its tool availability or asks user to run shell commands', () => {
    // The exact statements from the audit failure trace
    const doubtSample1 = `The problem is that the file-editing tools I was using earlier are no longer available to me in this turn. My current toolset only exposes web search/browsing tools, so I can't read back the file or repair it directly.`
    expect(AgentDoubtDetector.hasDoubtOrHelplessness(doubtSample1)).toBe(true)

    const doubtSample2 = `Could you run:\nwc -c src/components/MembersSection.tsx\nhead -20 src/components/MembersSection.tsx\nand paste the output?`
    expect(AgentDoubtDetector.hasDoubtOrHelplessness(doubtSample2)).toBe(true)

    const doubtSample3 = `Please restore the affected files from git with git checkout -- src/components/MembersSection.tsx and I'll redo them cleanly.`
    expect(AgentDoubtDetector.hasDoubtOrHelplessness(doubtSample3)).toBe(true)

    // Normal statement should NOT trigger doubt
    const normalResponse = `I have finished updating the component. Everything builds cleanly with npm run build.`
    expect(AgentDoubtDetector.hasDoubtOrHelplessness(normalResponse)).toBe(false)
  })

  it('does not inject coding rules or role instructions into default prompt', () => {
    const prompt = buildSystemPrompt('/test/workspace')
    expect(prompt).toContain('Workspace: /test/workspace')
    expect(prompt).toContain('File: <path>')
    expect(prompt).toContain('<<<<<<< SEARCH')
    expect(prompt).not.toContain('You are an expert')
    expect(prompt).not.toContain('"tool_call_name"')
  })

  it('successfully parses multiple stacked tool calls in a single turn', () => {
    const stackedTurn = `<thought>
I will read both the header and footer components simultaneously.
</thought>
Let me read both files at once:
<tool_call name="read_file">
{
  "AbsolutePath": "src/Header.tsx"
}
</tool_call>
<tool_call name="read_file">
{
  "AbsolutePath": "src/Footer.tsx"
}
</tool_call>`

    const parsed = ToolCallParser.parse(stackedTurn)
    expect(parsed.toolCalls.length).toBe(2)
    expect(parsed.toolCalls[0].name).toBe('read_file')
    expect(parsed.toolCalls[0].arguments.AbsolutePath).toBe('src/Header.tsx')
    expect(parsed.toolCalls[1].name).toBe('read_file')
    expect(parsed.toolCalls[1].arguments.AbsolutePath).toBe('src/Footer.tsx')
  })

  it('successfully parses stacked simple CLI commands like list_directory and grep_search', () => {
    const stackedTurn = `<thought>
I will list the directory and search for usages in parallel.
</thought>
<tool_call name="list_directory">
{
  "DirectoryPath": "src/components"
}
</tool_call>
<tool_call name="grep_search">
{
  "Query": "export const Header"
}
</tool_call>`

    const parsed = ToolCallParser.parse(stackedTurn)
    expect(parsed.toolCalls.length).toBe(2)
    expect(parsed.toolCalls[0].name).toBe('list_directory')
    expect(parsed.toolCalls[1].name).toBe('grep_search')
  })

  it('detects unfulfilled action statements when no tool calls are present', () => {
    // The exact phrase from user audit trace where agent stopped prematurely
    const intent1 = `Now let me read the PersonModal component to understand the card info layout:`
    expect(AgentIntentDetector.isUnfulfilledAction(intent1)).toBe(true)

    const intent2 = `Let me explore the client and src directories.`
    expect(AgentIntentDetector.isUnfulfilledAction(intent2)).toBe(true)

    const intent3 = `I will start by exploring the repository structure to find the people tab.`
    expect(AgentIntentDetector.isUnfulfilledAction(intent3)).toBe(true)

    const intent4 = `Let me look at PersonModal.tsx to understand the card info layout.`
    expect(AgentIntentDetector.isUnfulfilledAction(intent4)).toBe(true)

    // Completed task statements should NOT trigger unfulfilled action
    const completion1 = `I have finished updating the component. Everything builds cleanly with npm run build.`
    expect(AgentIntentDetector.isUnfulfilledAction(completion1)).toBe(false)

    const completion2 = `All changes have been made and the task is completed successfully.`
    expect(AgentIntentDetector.isUnfulfilledAction(completion2)).toBe(false)
  })

  it('includes project context alongside workspace path without role or rules', () => {
    const prompt = buildSystemPrompt('/test/workspace', 'PROJECT CONTEXT INFO')
    expect(prompt).toContain('Workspace: /test/workspace')
    expect(prompt).toContain('PROJECT CONTEXT INFO')
    expect(prompt).not.toContain('Response & Coding Rules')
  })

  it('sanitizes stale running sessions to idle on startup', () => {
    const testSession: Session = {
      id: 'test_zombie_session',
      title: 'Zombie Session',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'deepseek',
      workspacePath: '/test/workspace',
      autoApprove: false,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }

    SessionRepository.saveSession(testSession)
    expect(SessionRepository.getSessionById('test_zombie_session')?.status).toBe('running')

    SessionRepository.sanitizeSessionsOnStartup()
    expect(SessionRepository.getSessionById('test_zombie_session')?.status).toBe('idle')

    // Clean up
    SessionRepository.deleteSession('test_zombie_session')
  })

  it('provides AgentOrchestrator.abortAll() to stop all active sessions', () => {
    expect(typeof AgentOrchestrator.abortAll).toBe('function')
    expect(typeof AgentOrchestrator.hasActiveSession).toBe('function')
    expect(AgentOrchestrator.hasActiveSession('non_existent')).toBe(false)
    expect(() => AgentOrchestrator.abortAll()).not.toThrow()
  })

  it('detects stopped or cut-off turns before tool call JSON is output', () => {
    // Truncated assistant response like the user screenshot
    const cutOffText1 = `- User wants background continuous to footer. I made edits but the last replace got cut off — my message got truncated. Let me read the generator file to see current state.\nRead failed\n- Can't open local files with open tool. Use run_command to cat the file.`
    const isCutOff1 = /(?:let me|i need to|i will|use|run_command|read_file|write_file)[\s\w,.'"-]*$/i.test(cutOffText1.trim())
    expect(isCutOff1).toBe(true)

    // Complete finished response with no tools should NOT be flagged as cut off
    const normalCompletion = `I have finished checking the repository and verified that everything works properly.`
    const isCutOff2 = /(?:let me|i need to|i will|use|run_command|read_file|write_file)[\s\w,.'"-]*$/i.test(normalCompletion.trim())
    expect(isCutOff2).toBe(false)
  })

  it('detects clear task completion phrases without requiring finish tool call', () => {
    expect(AgentIntentDetector.isClearCompletion('All changes have been made and verified.')).toBe(true)
    expect(AgentIntentDetector.isClearCompletion('The task is completed successfully.')).toBe(true)
    expect(AgentIntentDetector.isClearCompletion('I have finished updating the files.')).toBe(true)
    expect(AgentIntentDetector.isClearCompletion('Now let me check the file: read_file')).toBe(false)
  })

  it('sets finite run-wide turn and tool-call budgets', () => {
    expect(MAX_AGENT_TURNS).toBe(80)
    expect(MAX_AGENT_TOOL_CALLS).toBe(200)
    expect(MAX_AGENT_RUN_MS).toBe(30 * 60 * 1000)
  })

  it('resolves pending user waits immediately when the run is aborted', async () => {
    const controller = new AbortController()
    let resolveWait: ((value: string) => void) | undefined
    const waiting = waitForUser<string>((resolve) => {
      resolveWait = resolve
    }, controller.signal, '')

    controller.abort()

    await expect(waiting).resolves.toBe('')
    resolveWait?.('late answer')
    await expect(waiting).resolves.toBe('')
  })

  it('runs recorded model turns, rejects an invalid batch, then executes and finishes', async () => {
    const session: Session = {
      id: 'integration_recorded_loop',
      title: 'Recorded loop',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'deepseek',
      workspacePath: process.cwd(),
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    const cases = JSON.parse(await (await import('node:fs/promises')).readFile(
      new URL('../fixtures/agent-evals.json', import.meta.url),
      'utf8',
    ))
    const fixture = cases.find((testCase: { id: string }) => testCase.id === 'invalid-batch-is-atomic')
    const responses = [...fixture.responses]
    const modelTurn = vi.fn(async () => ({ ok: true, text: responses.shift() }))
    const toolSpy = vi.spyOn(CustomToolsService, 'checkCapabilities').mockReturnValue({
      toolCallId: 'recorded',
      name: 'check_capabilities',
      output: 'capabilities available',
      isError: false,
    })
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})

    try {
      await AgentOrchestrator.runLoop(session, 'recorded task', new AbortController().signal, false, modelTurn)

      expect(modelTurn).toHaveBeenCalledTimes(fixture.responses.length)
      expect(toolSpy).not.toHaveBeenCalled()
      expect(session.status).toBe('idle')
      expect(saveTimeline.mock.calls.some(([item]) => item.content?.includes('Tool call validation failed') && item.content?.includes('No calls from this response were executed'))).toBe(true)
      expect(updateSession).toHaveBeenCalled()
    } finally {
      toolSpy.mockRestore()
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
    }
  })

  it('pauses immediately when the provider requires human intervention', async () => {
    const session: Session = {
      id: `intervention_loop_${Date.now()}`,
      title: 'Intervention loop',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'deepseek',
      fallbackTargets: ['qwen'],
      workspacePath: process.cwd(),
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    // `diagnostic` is set deliberately: the pause branch must win over the
    // provider-failure/fallback/recovery branch that used to swallow logins.
    const modelTurn = vi.fn(async () => ({
      ok: false,
      error: 'DeepSeek requires manual intervention: not signed in.',
      diagnostic: 'transport' as const,
      needsIntervention: true,
      interventionType: 'login_required' as const,
    }))
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})

    try {
      await AgentOrchestrator.runLoop(session, 'do the task', new AbortController().signal, false, modelTurn)

      expect(modelTurn).toHaveBeenCalledTimes(1)
      expect(session.targetId).toBe('deepseek')
      expect(session.status).toBe('paused')
      const pause = timeline.find((item) => item.content?.includes('Action Paused'))
      expect(pause?.content).toContain('not signed in')
      expect(updateSession).toHaveBeenCalled()
    } finally {
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
    }
  })

  it('loads recorded agent evaluation cases with expected outcomes', async () => {
    const { readFile } = await import('node:fs/promises')
    const { fileURLToPath } = await import('node:url')
    const fixtureUrl = new URL('../fixtures/agent-evals.json', import.meta.url)
    const cases = JSON.parse(await readFile(fileURLToPath(fixtureUrl), 'utf8'))
    expect(cases.map((testCase: { id: string }) => testCase.id)).toContain('invalid-batch-is-atomic')
    expect(cases.every((testCase: { responses: string[]; expected: { finishRequired: boolean } }) =>
      testCase.responses.length > 0 && testCase.expected.finishRequired,
    )).toBe(true)
  })

  it('runs the explicit-finish evaluation fixture and executes only expected tools', async () => {
    const { readFile } = await import('node:fs/promises')
    const cases = JSON.parse(await readFile(new URL('../fixtures/agent-evals.json', import.meta.url), 'utf8'))
    const fixture = cases.find((testCase: { id: string }) => testCase.id === 'explicit-finish-after-tool')
    const responses = [...fixture.responses]
    const modelTurn = vi.fn(async () => ({ ok: true, text: responses.shift() }))
    const toolSpy = vi.spyOn(CustomToolsService, 'checkCapabilities').mockReturnValue({
      toolCallId: 'recorded', name: 'check_capabilities', output: 'capabilities available', isError: false,
    })
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const session: Session = {
      id: 'integration_expected_tool', title: 'Expected tool', createdAt: Date.now(), updatedAt: Date.now(),
      targetId: 'deepseek', workspacePath: process.cwd(), autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG }, status: 'running',
    }

    try {
      await AgentOrchestrator.runLoop(session, fixture.input, new AbortController().signal, false, modelTurn)
      expect(toolSpy).toHaveBeenCalledTimes(fixture.expected.executedTools.length)
      expect(session.status).toBe('idle')
      const finish = saveTimeline.mock.calls.map(([item]) => item).find((item) => item.verification)
      expect(finish?.verification?.status).toBe('not_run')
    } finally {
      toolSpy.mockRestore()
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
    }
  })

  it('bounds oversized tool output and includes a recovery hint', () => {
    const bounded = truncateToolResult('x'.repeat(MAX_TOOL_RESULT_CHARS + 100))
    expect(bounded.length).toBeLessThan(MAX_TOOL_RESULT_CHARS + 100)
    expect(bounded).toContain('Output truncated')
  })

  it('rejects batch containing read_file_full as unsafe', async () => {
    const session: Session = {
      id: 'batch_test_unsafe',
      title: 'Batch test unsafe',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'deepseek',
      workspacePath: process.cwd(),
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    const responses = [
      `[
        {"tool_call_name":"list_directory","parameter":{"DirectoryPath":"."}},
        {"tool_call_name":"read_file_full","parameter":{"AbsolutePath":"package.json"}}
      ]`,
      `{"tool_call_name":"finish","parameter":{"summary":"Done"}}`
    ]
    const modelTurn = vi.fn(async () => ({ ok: true, text: responses.shift() }))
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})

    try {
      await AgentOrchestrator.runLoop(session, 'test', new AbortController().signal, false, modelTurn)
      expect(saveTimeline.mock.calls.some(([item]) => item.content?.includes('Rejected unsafe tool batch (list_directory, read_file_full); no calls were executed.'))).toBe(true)
    } finally {
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
    }
  })

  it('allows batching non-read tools like run_command without rejecting batch as unsafe', async () => {
    const session: Session = {
      id: 'batch_test_safe_non_read',
      title: 'Batch test safe non read',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'deepseek',
      workspacePath: process.cwd(),
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    const responses = [
      `[
        {"tool_call_name":"list_directory","parameter":{"DirectoryPath":"."}},
        {"tool_call_name":"run_command","parameter":{"CommandLine":"echo hello"}}
      ]`,
      `{"tool_call_name":"finish","parameter":{"summary":"Done"}}`
    ]
    const modelTurn = vi.fn(async () => ({ ok: true, text: responses.shift() }))
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})

    try {
      await AgentOrchestrator.runLoop(session, 'test', new AbortController().signal, false, modelTurn)
      expect(saveTimeline.mock.calls.some(([item]) => item.content?.includes('Rejected unsafe tool batch'))).toBe(false)
    } finally {
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
    }
  })

  it('injects durable run state and a compact tool menu after the first turn', async () => {
    const session: Session = {
      id: `state_injection_${Date.now()}`,
      title: 'State injection',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'deepseek',
      workspacePath: process.cwd(),
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    const { initRunState, clearRunState } = await import('../../src/main/services/agent/run-state')
    initRunState(session.id, 'inspect the repository')

    const responses = [
      '{"tool_call_name":"list_directory","parameter":{"DirectoryPath":"."}}',
      '{"tool_call_name":"finish","parameter":{"summary":"Done"}}',
    ]
    const prompts: string[] = []
    const modelTurn = vi.fn(async (prompt: string) => {
      prompts.push(prompt)
      return { ok: true, text: responses.shift() }
    })
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})
    const modifiedSpy = vi.spyOn(SessionRepository, 'getModifiedFiles').mockReturnValue([])

    try {
      await AgentOrchestrator.runLoop(session, 'inspect the repository', new AbortController().signal, false, modelTurn)
      expect(prompts[0]).not.toContain('Run State (authoritative')
      expect(prompts[1]).toContain('Run State (authoritative')
      expect(prompts[1]).toContain('inspect the repository')
    } finally {
      clearRunState(session.id)
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
      modifiedSpy.mockRestore()
    }
  })

  it('todo_write updates durable run state', async () => {
    const session: Session = {
      id: `todo_write_${Date.now()}`,
      title: 'Todo write',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'deepseek',
      workspacePath: process.cwd(),
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    const responses = [
      '{"tool_call_name":"todo_write","parameter":{"Todos":[{"text":"write code","status":"done"},{"text":"run tests","status":"in_progress"}]}}',
      '{"tool_call_name":"finish","parameter":{"summary":"Done","VerificationJustification":"tests not applicable"}}',
    ]
    const modelTurn = vi.fn(async () => ({ ok: true, text: responses.shift() }))
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})
    const modifiedSpy = vi.spyOn(SessionRepository, 'getModifiedFiles').mockReturnValue([])
    const { loadRunState, clearRunState } = await import('../../src/main/services/agent/run-state')

    try {
      await AgentOrchestrator.runLoop(session, 'plan the work', new AbortController().signal, false, modelTurn)
      const state = loadRunState(session.id)
      expect(state.todo).toEqual([
        { text: 'write code', status: 'done' },
        { text: 'run tests', status: 'in_progress' },
      ])
    } finally {
      clearRunState(session.id)
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
      modifiedSpy.mockRestore()
    }
  })

  it('refuses mutations from a truncated response and asks for a re-send', async () => {
    const session: Session = {
      id: 'truncated_mutation_test',
      title: 'Truncated mutation',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'deepseek',
      workspacePath: process.cwd(),
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    const responses = [
      '{"tool_call_name":"write_file","parameter":{"TargetFile":"a.ts","CodeContent":"const x = 1',
      '{"tool_call_name":"finish","parameter":{"summary":"Done"}}',
    ]
    const modelTurn = vi.fn(async () => ({ ok: true, text: responses.shift() }))
    const writeSpy = vi.spyOn(FilesystemTools, 'writeFile')
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})

    try {
      await AgentOrchestrator.runLoop(session, 'test', new AbortController().signal, false, modelTurn)
      expect(writeSpy).not.toHaveBeenCalled()
      expect(saveTimeline.mock.calls.some(([item]) => item.content?.includes('truncated response'))).toBe(true)
      expect(modelTurn).toHaveBeenCalledTimes(2)
    } finally {
      writeSpy.mockRestore()
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
    }
  })

  it('blocks write_file for an existing file that was never read', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-write-'))
    fs.writeFileSync(path.join(workspace, 'existing.txt'), 'original')
    const session: Session = {
      id: 'read_before_write_test',
      title: 'Read before write',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'deepseek',
      workspacePath: workspace,
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    const responses = [
      '{"tool_call_name":"write_file","parameter":{"TargetFile":"existing.txt","CodeContent":"replaced"}}',
      '{"tool_call_name":"finish","parameter":{"summary":"Done"}}',
    ]
    const modelTurn = vi.fn(async () => ({ ok: true, text: responses.shift() }))
    const writeSpy = vi.spyOn(FilesystemTools, 'writeFile')
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})

    try {
      await AgentOrchestrator.runLoop(session, 'test', new AbortController().signal, false, modelTurn)
      expect(writeSpy).not.toHaveBeenCalled()
      expect(fs.readFileSync(path.join(workspace, 'existing.txt'), 'utf8')).toBe('original')
    } finally {
      writeSpy.mockRestore()
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('does not finish code changes without verification or an explicit justification', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-finish-'))
    const session: Session = {
      id: 'finish_gate_test',
      title: 'Finish gate',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'deepseek',
      workspacePath: workspace,
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    const responses = [
      '{"tool_call_name":"write_file","parameter":{"TargetFile":"new.txt","CodeContent":"hello"}}',
      '{"tool_call_name":"finish","parameter":{"summary":"Done"}}',
      '{"tool_call_name":"finish","parameter":{"summary":"Done","VerificationJustification":"no test command in this repo"}}',
    ]
    const modelTurn = vi.fn(async () => ({ ok: true, text: responses.shift() }))
    const writeSpy = vi.spyOn(FilesystemTools, 'writeFile').mockReturnValue({
      toolCallId: 'c', name: 'write_file', output: 'success', isError: false,
    })
    const modifiedSpy = vi.spyOn(SessionRepository, 'getModifiedFiles').mockReturnValue([
      { path: 'new.txt', status: 'added', additions: 1, deletions: 0 },
    ])
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})

    try {
      await AgentOrchestrator.runLoop(session, 'test', new AbortController().signal, false, modelTurn)
      expect(modelTurn).toHaveBeenCalledTimes(3)
      const finished = timeline.find((item) => item.isFinish)
      expect(finished).toBeTruthy()
      expect(finished.verification.status).toBe('not_run')
    } finally {
      writeSpy.mockRestore()
      modifiedSpy.mockRestore()
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('blocks finish when a verification command failed', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-verify-'))
    const session: Session = {
      id: 'finish_verification_failed_test',
      title: 'Finish verification',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'deepseek',
      workspacePath: workspace,
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    const responses = [
      '{"tool_call_name":"run_command","parameter":{"CommandLine":"npm test"}}',
      '{"tool_call_name":"finish","parameter":{"summary":"Done"}}',
      '{"tool_call_name":"finish","parameter":{"summary":"Done"}}',
      '{"tool_call_name":"finish","parameter":{"summary":"Done"}}',
      '{"tool_call_name":"finish","parameter":{"summary":"Done"}}',
      '{"tool_call_name":"finish","parameter":{"summary":"Done"}}',
    ]
    const modelTurn = vi.fn(async () => ({ ok: true, text: responses.shift() }))
    const runSpy = vi.spyOn(ProcessRunner.prototype, 'run').mockResolvedValue({
      toolCallId: 'c', name: 'run_command', output: 'tests failed', isError: true, exitCode: 1,
    })
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})

    try {
      await AgentOrchestrator.runLoop(session, 'test', new AbortController().signal, false, modelTurn)
      expect(timeline.some((item) => item.isFinish)).toBe(false)
      expect(saveTimeline.mock.calls.some(([item]) => item.content?.includes('verification failed repeatedly'))).toBe(true)
      expect(session.status).toBe('paused')
    } finally {
      runSpy.mockRestore()
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('auto-finishes in 1 web-chat turn (Option A) when local decoder applies edit and verification passes', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-local-autofinish-'))
    const session: Session = {
      id: `local_autofinish_${Date.now()}`,
      title: 'Local decoder auto-finish',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'gemini',
      workspacePath: workspace,
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    const modelTurn = vi.fn(async () => ({
      ok: true,
      text: 'File: src/hello.ts\n```ts\nexport const hello = "world"\n```\n```bash\nnpm test\n```',
    }))
    const localDecoder = vi.fn(async () => ({
      ok: true,
      parsed: {
        cleanContent: 'Created src/hello.ts and ran tests.',
        toolCalls: [
          {
            id: 'ld_1',
            name: 'write_file',
            arguments: { TargetFile: 'src/hello.ts', CodeContent: 'export const hello = "world"', Overwrite: true },
          },
          {
            id: 'ld_2',
            name: 'run_command',
            arguments: { CommandLine: 'npm test' },
          },
        ],
        finished: false,
      },
    }))
    const runSpy = vi.spyOn(ProcessRunner.prototype, 'run').mockResolvedValue({
      toolCallId: 'ld_2',
      name: 'run_command',
      output: 'All tests passed',
      isError: false,
      exitCode: 0,
    })
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})
    const modifiedSpy = vi.spyOn(SessionRepository, 'getModifiedFiles').mockReturnValue([])

    try {
      await AgentOrchestrator.runLoop(session, 'create hello.ts', new AbortController().signal, false, modelTurn, localDecoder)
      expect(modelTurn).toHaveBeenCalledTimes(1)
      expect(localDecoder).toHaveBeenCalledTimes(1)
      expect(fs.readFileSync(path.join(workspace, 'src/hello.ts'), 'utf8')).toBe('export const hello = "world"')
      expect(timeline.some((item) => item.isFinish && item.verification?.status === 'passed')).toBe(true)
      expect(session.status).toBe('idle')
    } finally {
      runSpy.mockRestore()
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
      modifiedSpy.mockRestore()
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('follows up to web chat when local decoder emits read_file or when verification fails', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-local-followup-'))
    fs.writeFileSync(path.join(workspace, 'notes.txt'), 'secret_value = 42', 'utf8')
    const session: Session = {
      id: `local_followup_${Date.now()}`,
      title: 'Local decoder follow-up',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'gemini',
      workspacePath: workspace,
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    const promptsSent: string[] = []
    const modelTurn = vi.fn(async (p: string) => {
      promptsSent.push(p)
      return { ok: true, text: `reply ${promptsSent.length}` }
    })
    let turn = 0
    const localDecoder = vi.fn(async () => {
      turn++
      if (turn === 1) {
        return {
          ok: true,
          parsed: {
            cleanContent: 'Reading notes.txt',
            toolCalls: [{ id: 'ld_read', name: 'read_file', arguments: { AbsolutePath: 'notes.txt' } }],
            finished: false,
          },
        }
      }
      return {
        ok: true,
        parsed: {
          cleanContent: 'The secret value is 42.',
          toolCalls: [],
          finished: true,
        },
      }
    })
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})
    const modifiedSpy = vi.spyOn(SessionRepository, 'getModifiedFiles').mockReturnValue([])

    try {
      await AgentOrchestrator.runLoop(session, 'what is in notes.txt?', new AbortController().signal, false, modelTurn, localDecoder)
      expect(modelTurn).toHaveBeenCalledTimes(2)
      expect(promptsSent[1]).toContain('secret_value = 42')
      expect(timeline.some((item) => item.isFinish && item.content?.includes('42'))).toBe(true)
      expect(session.status).toBe('idle')
    } finally {
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
      modifiedSpy.mockRestore()
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('does NOT auto-finish after a non-verification shell command (e.g. cat) even if an earlier turn passed verification', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-no-false-finish-'))
    fs.writeFileSync(path.join(workspace, 'downloader.py'), 'print("v1")\n', 'utf8')
    const session: Session = {
      id: `no_false_finish_${Date.now()}`,
      title: 'No false finish on cat',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'gemini',
      workspacePath: workspace,
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    const promptsSent: string[] = []
    const modelTurn = vi.fn(async (p: string) => {
      promptsSent.push(p)
      return { ok: true, text: `turn ${promptsSent.length}` }
    })
    let turn = 0
    const localDecoder = vi.fn(async () => {
      turn++
      if (turn === 1) {
        // Inspection command (not verification) -> MUST follow up, NOT auto-finish!
        return {
          ok: true,
          parsed: {
            cleanContent: '',
            toolCalls: [{ id: 'c_cat', name: 'run_command', arguments: { CommandLine: 'cat downloader.py' } }],
            finished: false,
          },
        }
      }
      // Turn 2: apply_patch without prior read_file + py_compile -> should succeed & auto-finish!
      return {
        ok: true,
        parsed: {
          cleanContent: 'Patched downloader.py and verified.',
          toolCalls: [
            {
              id: 'c_patch',
              name: 'apply_patch',
              arguments: {
                TargetFile: 'downloader.py',
                Edits: [{ TargetContent: 'print("v1")', ReplacementContent: 'print("v2")' }],
              },
            },
            {
              id: 'c_ver',
              name: 'run_command',
              arguments: { CommandLine: 'python3 -m py_compile downloader.py' },
            },
          ],
          finished: false,
        },
      }
    })
    const runSpy = vi.spyOn(ProcessRunner.prototype, 'run').mockImplementation(async (id, cmd) => ({
      toolCallId: id,
      name: 'run_command',
      output: cmd.includes('cat') ? 'print("v1")\n' : 'compile OK',
      isError: false,
      exitCode: 0,
    }))
    // Seed timeline with an earlier passing verification command from a previous task in the same session
    const timeline: any[] = [
      {
        id: 'old_ver',
        sessionId: session.id,
        role: 'tool',
        timestamp: Date.now() - 10_000,
        toolCall: {
          id: 'old_c',
          name: 'run_command',
          args: { CommandLine: 'npm test' },
          status: 'auto_approved',
          result: { toolCallId: 'old_c', name: 'run_command', output: 'ok', isError: false, exitCode: 0 },
        },
      },
    ]
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})
    const modifiedSpy = vi.spyOn(SessionRepository, 'getModifiedFiles').mockReturnValue([])

    try {
      await AgentOrchestrator.runLoop(session, 'fix downloader.py', new AbortController().signal, false, modelTurn, localDecoder)
      expect(modelTurn).toHaveBeenCalledTimes(2)
      expect(promptsSent[1]).toContain('print("v1")')
      expect(fs.readFileSync(path.join(workspace, 'downloader.py'), 'utf8')).toBe('print("v2")\n')
      expect(timeline.some((item) => item.isFinish && item.verification?.status === 'passed')).toBe(true)
      expect(session.status).toBe('idle')
    } finally {
      runSpy.mockRestore()
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
      modifiedSpy.mockRestore()
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('consumes a pre-scraped initialResponse directly without re-sending it to web chat, then continues the loop', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-scrape-continue-'))
    fs.writeFileSync(path.join(workspace, 'app.py'), 'x = 1\n', 'utf8')
    const session: Session = {
      id: `scrape_continue_${Date.now()}`,
      title: 'Scrape and continue',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'gemini',
      workspacePath: workspace,
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    const promptsSent: string[] = []
    const modelTurn = vi.fn(async (p: string) => {
      promptsSent.push(p)
      return { ok: true, text: 'STATUS: DONE\nConfirmed x = 1.' }
    })
    let decodeTurn = 0
    const localDecoder = vi.fn(async (raw: string) => {
      decodeTurn++
      if (decodeTurn === 1) {
        expect(raw).toContain('Please read app.py')
        return {
          ok: true,
          parsed: {
            cleanContent: 'Reading app.py',
            toolCalls: [{ id: 'sc_read', name: 'read_file', arguments: { AbsolutePath: 'app.py' } }],
            finished: false,
          },
        }
      }
      return {
        ok: true,
        parsed: { cleanContent: 'Confirmed x = 1.', toolCalls: [], finished: true },
      }
    })
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})
    const modifiedSpy = vi.spyOn(SessionRepository, 'getModifiedFiles').mockReturnValue([])

    try {
      await AgentOrchestrator.runLoop(
        session,
        '',
        new AbortController().signal,
        false,
        modelTurn,
        localDecoder,
        { ok: true, text: 'Please read app.py' },
      )
      // Turn 1 consumed initialResponse directly; only Turn 2 called modelTurn with the read_file result
      expect(modelTurn).toHaveBeenCalledTimes(1)
      expect(promptsSent[0]).toContain('x = 1')
      expect(timeline.some((item) => item.isFinish && item.content?.includes('Confirmed x = 1'))).toBe(true)
      expect(session.status).toBe('idle')
    } finally {
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
      modifiedSpy.mockRestore()
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('never sends format-recovery prompts back to web chat when local decoder returns 0 actions', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-no-format-nag-'))
    const session: Session = {
      id: `no_format_nag_${Date.now()}`,
      title: 'No format nag',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'gemini',
      workspacePath: workspace,
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    const modelTurn = vi.fn(async () => ({
      ok: true,
      text: 'Semua selesai! Mau saya tambahkan fitur lain?',
    }))
    const localDecoder = vi.fn(async () => ({
      ok: true,
      parsed: {
        cleanContent: 'Semua selesai! Mau saya tambahkan fitur lain?',
        toolCalls: [],
        finished: false,
      },
    }))
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})
    const modifiedSpy = vi.spyOn(SessionRepository, 'getModifiedFiles').mockReturnValue([])

    try {
      await AgentOrchestrator.runLoop(session, 'cek status', new AbortController().signal, false, modelTurn, localDecoder)
      expect(modelTurn).toHaveBeenCalledTimes(1)
      expect(timeline.some((item) => item.content?.includes('Format/Execution Issue'))).toBe(false)
      expect(timeline.some((item) => item.isFinish && item.content?.includes('Mau saya tambahkan fitur lain'))).toBe(true)
      expect(session.status).toBe('idle')
    } finally {
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
      modifiedSpy.mockRestore()
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('uses localFollowUpDecider to generate natural follow-up (no Turn/Run State headers) and execute finish tool with summary', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-local-decider-'))
    const session: Session = {
      id: `local_decider_${Date.now()}`,
      title: 'Local decider follow-up and finish',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'gemini',
      workspacePath: workspace,
      autoApprove: true,
      delays: { ...DEFAULT_AGENT_DELAYS_CONFIG, cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
      customTools: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
      status: 'running',
    }
    const promptsSent: string[] = []
    const modelTurn = vi.fn(async (p: string) => {
      promptsSent.push(p)
      return { ok: true, text: `reply ${promptsSent.length}` }
    })
    let turn = 0
    const localDecoder = vi.fn(async () => {
      turn++
      if (turn === 1) {
        return {
          ok: true,
          parsed: {
            cleanContent: '',
            toolCalls: [{ id: 'd_1', name: 'run_command', arguments: { CommandLine: 'python3 --version' } }],
            finished: false,
          },
        }
      }
      return {
        ok: true,
        parsed: {
          cleanContent: '',
          toolCalls: [
            { id: 'd_2', name: 'write_file', arguments: { TargetFile: 'dl.py', CodeContent: 'print("ok")\n', Overwrite: true } },
            { id: 'd_3', name: 'run_command', arguments: { CommandLine: 'python3 -m py_compile dl.py' } },
          ],
          finished: false,
        },
      }
    })
    let deciderTurn = 0
    const localFollowUpDecider = vi.fn(async () => {
      deciderTurn++
      if (deciderTurn === 1) {
        return {
          ok: true,
          data: {
            decision: 'follow_up' as const,
            followUpPrompt: 'Versi Python di sistem adalah Python 3.10.12. Lanjutkan buatkan skripnya.',
          },
        }
      }
      return {
        ok: true,
        data: {
          decision: 'finish' as const,
          summary: 'Skrip dl.py berhasil dibuat dan lolos compile. Cara pakai: python3 dl.py',
        },
      }
    })
    const runSpy = vi.spyOn(ProcessRunner.prototype, 'run').mockImplementation(async (id, cmd) => ({
      toolCallId: id,
      name: 'run_command',
      output: cmd.includes('--version') ? 'Python 3.10.12' : 'compile OK',
      isError: false,
      exitCode: 0,
    }))
    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})
    const modifiedSpy = vi.spyOn(SessionRepository, 'getModifiedFiles').mockReturnValue([])

    try {
      await AgentOrchestrator.runLoop(
        session,
        'buat skrip download',
        new AbortController().signal,
        false,
        modelTurn,
        localDecoder,
        undefined,
        localFollowUpDecider,
      )
      expect(modelTurn).toHaveBeenCalledTimes(2)
      // Turn 2 follow-up must be natural (generated by local LLM) with NO Run State / Turn headers
      expect(promptsSent[1]).toBe('Versi Python di sistem adalah Python 3.10.12. Lanjutkan buatkan skripnya.')
      expect(promptsSent[1]).not.toContain('Run State')
      expect(promptsSent[1]).not.toContain('Turn:')
      // Single canonical finish card emitted (no duplicate `finish` tool card)
      expect(timeline.some((item) => item.toolCall?.name === 'finish')).toBe(false)
      expect(timeline.filter((item) => item.isFinish)).toHaveLength(1)
      expect(timeline.some((item) => item.isFinish && item.content?.includes('Cara pakai: python3 dl.py'))).toBe(true)
      expect(session.status).toBe('idle')
    } finally {
      runSpy.mockRestore()
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
      modifiedSpy.mockRestore()
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('sends a free-form recovery prompt (not JSON tool format warning) when localDecoder fails in free-form mode', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-orch-freeform-rec-'))
    const session: Session = {
      id: `freeform_rec_${Date.now()}`,
      title: 'Free-form recovery test',
      workspacePath: workspace,
      targetId: 'deepseek',
      status: 'running',
      autoApprove: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    const promptsSent: string[] = []
    let turn = 0
    const modelTurn = vi.fn(async (promptText: string) => {
      promptsSent.push(promptText)
      turn++
      if (turn === 1) return { ok: true, text: 'Saya akan mulai mengecek file nanti.' }
      return { ok: true, text: 'STATUS: DONE\nSelesai.' }
    })

    const localDecoder = vi.fn(async (raw: string) => {
      if (raw.includes('STATUS: DONE')) {
        return { ok: true, parsed: { cleanContent: 'Selesai.', toolCalls: [], finished: true } }
      }
      return { ok: false, error: 'decoder timeout' }
    })

    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})
    const modifiedSpy = vi.spyOn(SessionRepository, 'getModifiedFiles').mockReturnValue([])

    try {
      await AgentOrchestrator.runLoop(
        session,
        'validasi file',
        new AbortController().signal,
        false,
        modelTurn,
        localDecoder,
      )
      expect(promptsSent).toHaveLength(2)
      expect(promptsSent[1]).toContain('File: <path>')
      expect(promptsSent[1]).toContain('Run: <command>')
      expect(promptsSent[1]).not.toContain('Output a JSON tool call object')
    } finally {
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
      modifiedSpy.mockRestore()
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('preserves multi-file followUpPrompt up to MAX_TURN_RESULTS_CHARS (80k) instead of truncating at 24k', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-orch-turn-budget-'))
    const session: Session = {
      id: `turn_budget_${Date.now()}`,
      title: 'Turn budget test',
      workspacePath: workspace,
      targetId: 'deepseek',
      status: 'running',
      autoApprove: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    const middleMarker = 'MIDDLE_FILE_CONTENT_MUST_SURVIVE_40K_PROMPT'
    const largeFollowUp = `${'A'.repeat(20_000)}\n${middleMarker}\n${'B'.repeat(20_000)}`

    const promptsSent: string[] = []
    let turn = 0
    const modelTurn = vi.fn(async (promptText: string) => {
      promptsSent.push(promptText)
      turn++
      if (turn === 1) return { ok: true, text: 'Read files' }
      return { ok: true, text: 'STATUS: DONE\nSelesai.' }
    })

    const localDecoder = vi.fn(async (raw: string) => {
      if (raw.includes('STATUS: DONE')) {
        return { ok: true, parsed: { cleanContent: 'Selesai.', toolCalls: [], finished: true } }
      }
      return {
        ok: true,
        parsed: {
          cleanContent: '',
          toolCalls: [{ id: 'tc_1', name: 'list_directory', arguments: { DirectoryPath: '.' } }],
          finished: false,
        },
      }
    })

    const localFollowUpDecider = vi.fn(async () => ({
      ok: true,
      data: {
        decision: 'follow_up' as const,
        followUpPrompt: largeFollowUp,
      },
    }))

    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})
    const modifiedSpy = vi.spyOn(SessionRepository, 'getModifiedFiles').mockReturnValue([])

    try {
      await AgentOrchestrator.runLoop(
        session,
        'audit banyak file',
        new AbortController().signal,
        false,
        modelTurn,
        localDecoder,
        undefined,
        localFollowUpDecider,
      )
      expect(promptsSent).toHaveLength(2)
      expect(promptsSent[1].length).toBeGreaterThan(40_000)
      expect(promptsSent[1]).toContain(middleMarker)
    } finally {
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
      modifiedSpy.mockRestore()
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('keeps executing file write/read calls after a failed patch and only skips subsequent run_command calls', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-selective-failfast-'))
    const existingFile = path.join(workspace, 'existing.txt')
    const newFile = path.join(workspace, 'created.txt')
    fs.writeFileSync(existingFile, 'hello world\n', 'utf8')

    const session: Session = {
      id: `selective_failfast_${Date.now()}`,
      title: 'Selective Fail-Fast',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      targetId: 'deepseek',
      workspacePath: workspace,
      autoApprove: true,
      status: 'running',
      delays: { cooldownTimerMs: 0, toolExecutionDelayMs: 0 },
    }

    const phases: string[] = []
    AgentOrchestrator.setCallbacks({
      onTimelineUpdate: () => {},
      onSessionUpdate: () => {},
      onTerminalChunk: () => {},
      onAgentStatusChange: (act) => phases.push(act.phase),
    })

    const runSpy = vi.spyOn(ProcessRunner.prototype, 'run')
    let turn = 0
    const modelTurn = vi.fn(async () => {
      turn++
      if (turn === 1) return { ok: true, text: 'Apply edits and run bash' }
      return { ok: true, text: 'Done after reviewing errors.' }
    })
    const localDecoder = vi.fn(async (raw: string) => {
      if (raw.includes('Apply edits')) {
        return {
          ok: true,
          parsed: {
            cleanContent: '',
            toolCalls: [
              {
                id: 'tc_fail_patch',
                name: 'replace_file_content',
                arguments: {
                  TargetFile: existingFile,
                  TargetContent: 'NON_EXISTENT_TEXT',
                  ReplacementContent: 'UPDATED',
                },
              },
              {
                id: 'tc_write_ok',
                name: 'write_file',
                arguments: {
                  TargetFile: newFile,
                  CodeContent: 'written despite earlier patch failure\n',
                  Overwrite: true,
                },
              },
              {
                id: 'tc_read_ok',
                name: 'read_file',
                arguments: { AbsolutePath: existingFile },
              },
              {
                id: 'tc_bash_skip',
                name: 'run_command',
                arguments: { CommandLine: 'echo should_be_skipped' },
              },
            ],
            finished: false,
          },
        }
      }
      return { ok: true, parsed: { cleanContent: 'All done', toolCalls: [], finished: true } }
    })

    const observedResults: any[] = []
    const localFollowUpDecider = vi.fn(async (input: any) => {
      observedResults.push(...input.toolResults)
      return { ok: true, data: { decision: 'finish' as const, summary: 'Finished with partial results' } }
    })

    const timeline: any[] = []
    const saveTimeline = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => { timeline.push(item) })
    const getTimeline = vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    const updateSession = vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})
    const modifiedSpy = vi.spyOn(SessionRepository, 'getModifiedFiles').mockReturnValue([])

    try {
      await AgentOrchestrator.runLoop(
        session,
        'patch, write, read, then run bash',
        new AbortController().signal,
        false,
        modelTurn,
        localDecoder,
        undefined,
        localFollowUpDecider,
      )

      // 1. write_file succeeded despite preceding replace_file_content failure
      expect(fs.existsSync(newFile)).toBe(true)
      expect(fs.readFileSync(newFile, 'utf8')).toContain('written despite earlier patch failure')
      // 2. read_file succeeded
      const readRes = observedResults.find((r) => r.toolCallId === 'tc_read_ok')
      expect(readRes?.isError).toBe(false)
      expect(readRes?.output).toContain('hello world')
      // 3. run_command was skipped (never executed)
      expect(runSpy).not.toHaveBeenCalled()
      const bashRes = observedResults.find((r) => r.toolCallId === 'tc_bash_skip')
      expect(bashRes?.isError).toBe(true)
      expect(bashRes?.output).toContain("Skipped: Canceled because preceding action 'replace_file_content' failed.")
      // 4. Activity phases emitted cleanly including idle on finish
      expect(phases).toContain('building_prompt')
      expect(phases).toContain('waiting_webchat')
      expect(phases).toContain('decoding_response')
      expect(phases).toContain('executing_tools')
      expect(phases).toContain('verifying_result')
      expect(phases[phases.length - 1]).toBe('idle')
    } finally {
      runSpy.mockRestore()
      saveTimeline.mockRestore()
      getTimeline.mockRestore()
      updateSession.mockRestore()
      modifiedSpy.mockRestore()
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  })
})
