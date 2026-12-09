import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, it, expect, vi } from 'vitest'
import {
  coordinatorChatStructured,
  toGeminiSchema,
  _resetGeminiRoundRobinForTests,
} from '../../src/main/services/local-llm/coordinator-client'
import {
  isSafeReadOnlyDepCommand,
  assembleEscalationPrompt,
  checkFileIntegrity,
  buildErrorFollowUpPrompt,
  materializeDirectCalls,
} from '../../src/main/services/agent/mitm-coordinator'
import { extractResponseBlocks } from '../../src/main/services/agent/local-decoder'
import { AgentOrchestrator } from '../../src/main/services/agent/orchestrator'
import { SessionRepository } from '../../src/main/services/db/repository'
import type { Session } from '@shared/types'
import { DEFAULT_CUSTOM_TOOLS_CONFIG } from '@shared/types'

describe('CoordinatorClient (Gemini Flash-Lite + Ollama lfm3 fallback)', () => {
  it('converts JSON Schema to Gemini OpenAPI-subset schema cleanly', () => {
    const converted = toGeminiSchema({
      type: 'object',
      additionalProperties: false,
      properties: {
        route: { type: 'string', enum: ['', 'local_direct', 'escalate_webchat'] },
        items: { type: 'array', items: { type: 'string' } },
      },
      required: ['route'],
    })
    expect(converted.type).toBe('OBJECT')
    expect(converted.additionalProperties).toBeUndefined()
    expect((converted.properties as any).route.type).toBe('STRING')
    expect((converted.properties as any).route.enum).toEqual(['local_direct', 'escalate_webchat'])
    expect((converted.properties as any).items.items.type).toBe('STRING')
  })

  it('uses Gemini API in auto mode when API key is configured', async () => {
    const mockFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{"route":"local_direct","reason":"simple"}' }] } }],
      }),
    })) as unknown as typeof fetch

    const mockOllama = vi.fn()

    const res = await coordinatorChatStructured<{ route: string; reason: string }>({
      messages: [{ role: 'user', content: 'delete temp.txt' }],
      schema: { type: 'object', properties: { route: { type: 'string' } } },
      config: { backend: 'auto', geminiApiKey: 'test-key', geminiModel: 'gemini-2.5-flash-lite' },
      fetchImpl: mockFetch,
      ollamaChatFn: mockOllama as any,
    })

    expect(res.ok).toBe(true)
    expect(res.provider).toBe('gemini')
    expect(res.fallbackUsed).toBe(false)
    expect(res.data?.route).toBe('local_direct')
    expect(mockOllama).not.toHaveBeenCalled()
  })

  it('automatically falls back to local Ollama lfm3 when Gemini returns HTTP 429', async () => {
    const mockFetch = vi.fn(async () => ({
      ok: false,
      status: 429,
      text: async () => 'Quota exceeded',
    })) as unknown as typeof fetch

    const mockOllama = vi.fn(async () => ({
      ok: true,
      data: { route: 'escalate_webchat', reason: 'fallback' },
      durationMs: 12,
    }))

    const res = await coordinatorChatStructured<{ route: string; reason: string }>({
      messages: [{ role: 'user', content: 'build music app' }],
      schema: { type: 'object', properties: { route: { type: 'string' } } },
      config: { backend: 'auto', geminiApiKey: 'test-key' },
      fetchImpl: mockFetch,
      ollamaChatFn: mockOllama as any,
    })

    expect(res.ok).toBe(true)
    expect(res.provider).toBe('ollama')
    expect(res.fallbackUsed).toBe(true)
    expect(res.data?.route).toBe('escalate_webchat')
    // Tries only the 2 round-robin Gemini models (3.5 and 3.1), then falls back directly to local Ollama
    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(mockOllama).toHaveBeenCalledTimes(1)
  })

  it('round-robins between gemini-3.5-flash-lite and gemini-3.1-flash-lite and falls back across models on 429', async () => {
    _resetGeminiRoundRobinForTests()
    const requestedUrls: string[] = []
    const mockFetch = vi.fn(async (url: any) => {
      const u = String(url)
      requestedUrls.push(u)
      // Simulate 429 on 3rd call (first attempt of 3rd request) so it falls back to the sibling model
      if (requestedUrls.length === 3) {
        return { ok: false, status: 429, text: async () => 'Quota exceeded' }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
        }),
      }
    }) as unknown as typeof fetch

    const req = {
      messages: [{ role: 'user' as const, content: 'ping' }],
      schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
      config: { backend: 'gemini' as const, geminiApiKey: 'test-key' },
      fetchImpl: mockFetch,
    }

    const r1 = await coordinatorChatStructured<{ ok: boolean }>(req)
    const r2 = await coordinatorChatStructured<{ ok: boolean }>(req)
    const r3 = await coordinatorChatStructured<{ ok: boolean }>(req)

    expect(r1.ok).toBe(true)
    expect(r1.model).toBe('gemini-3.5-flash-lite')
    expect(r1.fallbackUsed).toBe(false)

    expect(r2.ok).toBe(true)
    expect(r2.model).toBe('gemini-3.1-flash-lite')
    expect(r2.fallbackUsed).toBe(false)

    // 3rd request starts on 3.5-flash-lite (gets 429) -> falls back to 3.1-flash-lite
    expect(r3.ok).toBe(true)
    expect(r3.model).toBe('gemini-3.1-flash-lite')
    expect(r3.fallbackUsed).toBe(true)
    expect(requestedUrls[0]).toContain('/models/gemini-3.5-flash-lite:')
    expect(requestedUrls[1]).toContain('/models/gemini-3.1-flash-lite:')
    expect(requestedUrls[2]).toContain('/models/gemini-3.5-flash-lite:')
    expect(requestedUrls[3]).toContain('/models/gemini-3.1-flash-lite:')
  })
})

describe('MITM Coordinator helpers (triage safety, context assembly, integrity)', () => {
  it('allows only safe read-only dependency check commands', () => {
    expect(isSafeReadOnlyDepCommand('python3 --version')).toBe(true)
    expect(isSafeReadOnlyDepCommand('node -v')).toBe(true)
    expect(isSafeReadOnlyDepCommand('which ffmpeg')).toBe(true)
    expect(isSafeReadOnlyDepCommand('yt-dlp --version')).toBe(true)

    expect(isSafeReadOnlyDepCommand('rm -rf /tmp/foo')).toBe(false)
    expect(isSafeReadOnlyDepCommand('node -v && rm foo')).toBe(false)
    expect(isSafeReadOnlyDepCommand('curl https://evil.example')).toBe(false)
  })

  it('materializes write_file directly from a user-pasted code block without escalating to Web Chat', () => {
    const userPrompt = 'Simpan kode ini ke player.html:\n```html\n<!DOCTYPE html>\n<html><body>ok</body></html>\n```'
    const ext = extractResponseBlocks(userPrompt)
    const calls = materializeDirectCalls(
      [
        { tool: 'write_file', path: 'player.html', block_id: 'BLOCK_1' },
        { tool: 'write_file', path: 'invented.html' }, // no block_id or content -> ignored
      ],
      ext,
    )
    expect(calls).toHaveLength(1)
    expect(calls[0].name).toBe('write_file')
    expect(calls[0].arguments.TargetFile).toBe('player.html')
    expect(calls[0].arguments.CodeContent).toContain('<!DOCTYPE html>')
  })

  it('materializes lightweight inline content and respects customTools toggles', () => {
    const allowedCalls = materializeDirectCalls(
      [
        { tool: 'write_file', path: 'hello.py', content: 'print("hello")\n' },
        { tool: 'run_command', command: 'python3 hello.py' },
      ],
      undefined,
      DEFAULT_CUSTOM_TOOLS_CONFIG,
    )
    expect(allowedCalls).toHaveLength(2)
    expect(allowedCalls[0].name).toBe('write_file')
    expect(allowedCalls[0].arguments.CodeContent).toBe('print("hello")\n')
    expect(allowedCalls[1].name).toBe('run_command')

    const restrictedCalls = materializeDirectCalls(
      [
        { tool: 'write_file', path: 'hello.py', content: 'print("hello")\n' },
        { tool: 'delete_file', path: 'old.py' },
        { tool: 'run_command', command: 'python3 hello.py' },
        { tool: 'read_file', path: 'README.md' },
      ],
      undefined,
      {
        ...DEFAULT_CUSTOM_TOOLS_CONFIG,
        enableFileMutation: false,
        enableRunCommand: false,
      },
    )
    expect(restrictedCalls).toHaveLength(1)
    expect(restrictedCalls[0].name).toBe('read_file')
  })

  it('assembles a free-form escalation prompt with relevant files and system environment', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-mitm-ctx-'))
    try {
      fs.writeFileSync(path.join(tmpDir, 'player.html'), '<html><body>hello</body></html>', 'utf8')
      const prompt = assembleEscalationPrompt({
        userTask: 'Tambahkan tombol shuffle di player.html',
        workspaceRoot: tmpDir,
        workspaceTree: 'player.html',
        filePaths: ['player.html'],
        dependencyOutputs: [{ command: 'python3 --version', output: 'Python 3.12.3' }],
      })

      expect(prompt).toContain(`Workspace: ${tmpDir}`)
      expect(prompt).toContain('System Environment:')
      expect(prompt).toContain('Python 3.12.3')
      expect(prompt).toContain('File: `player.html`')
      expect(prompt).toContain('<html><body>hello</body></html>')
      expect(prompt).toContain('File: <path>')
      expect(prompt).toContain('<<<<<<< SEARCH')
      expect(prompt).toContain('Tambahkan tombol shuffle di player.html')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('detects empty files, invalid JSON, and truncated HTML in checkFileIntegrity', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-mitm-int-'))
    try {
      const emptyFile = path.join(tmpDir, 'empty.txt')
      fs.writeFileSync(emptyFile, '   \n', 'utf8')
      expect(checkFileIntegrity(emptyFile).ok).toBe(false)

      const badJson = path.join(tmpDir, 'bad.json')
      fs.writeFileSync(badJson, '{ "a": 1, ', 'utf8')
      expect(checkFileIntegrity(badJson).ok).toBe(false)

      const goodJson = path.join(tmpDir, 'good.json')
      fs.writeFileSync(goodJson, '{ "a": 1 }', 'utf8')
      expect(checkFileIntegrity(goodJson).ok).toBe(true)

      const badHtml = path.join(tmpDir, 'cut.html')
      fs.writeFileSync(badHtml, '<!DOCTYPE html><html><body><div>cut off', 'utf8')
      expect(checkFileIntegrity(badHtml).ok).toBe(false)

      const goodHtml = path.join(tmpDir, 'ok.html')
      fs.writeFileSync(goodHtml, '<!DOCTYPE html><html><body><div>ok</div></body></html>', 'utf8')
      expect(checkFileIntegrity(goodHtml).ok).toBe(true)

      const followUp = buildErrorFollowUpPrompt({
        workspaceRoot: tmpDir,
        integrityIssues: [checkFileIntegrity(badJson)],
      })
      expect(followUp).toContain('bad.json')
      expect(followUp).toContain('Invalid JSON')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('Orchestrator MITM end-to-end integration', () => {
  it('executes a light local_direct task (delete_file) and finishes with 0 Web Chat calls', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-mitm-direct-'))
    const junkPath = path.join(tmpDir, 'junk.txt')
    fs.writeFileSync(junkPath, 'delete me', 'utf8')

    const session: Session = {
      id: `mitm_direct_${Date.now()}`,
      title: 'MITM direct test',
      workspacePath: tmpDir,
      targetId: 'deepseek',
      status: 'running',
      autoApprove: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    const timeline: any[] = []
    vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => {
      timeline.push(item)
    })
    vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})

    const webChatSpy = vi.fn(async () => ({ ok: true, text: 'should not be called' }))

    try {
      await AgentOrchestrator.runLoop(
        session,
        'hapus file junk.txt',
        new AbortController().signal,
        false,
        webChatSpy,
        undefined,
        undefined,
        undefined,
        async () => ({
          route: 'local_direct',
          reason: 'Simple file deletion',
          directCalls: [
            { id: 'del_1', name: 'delete_file', arguments: { TargetFile: 'junk.txt' } },
          ],
          neededFiles: [],
          dependencyChecks: [],
        }),
      )

      expect(webChatSpy).not.toHaveBeenCalled()
      expect(fs.existsSync(junkPath)).toBe(false)
      expect(timeline.some((t) => t.toolCall?.name === 'finish')).toBe(true)
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('escalates with curated context and auto-recovers when a written JSON file fails integrity check', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-mitm-recover-'))
    const cfgPath = path.join(tmpDir, 'config.json')
    fs.writeFileSync(cfgPath, '{"version": 1}', 'utf8')

    const session: Session = {
      id: `mitm_recover_${Date.now()}`,
      title: 'MITM recover test',
      workspacePath: tmpDir,
      targetId: 'deepseek',
      status: 'running',
      autoApprove: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    const timeline: any[] = []
    vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => {
      timeline.push(item)
    })
    vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})
    vi.spyOn(SessionRepository, 'recordModifiedFile').mockImplementation(() => {})
    vi.spyOn(SessionRepository, 'getModifiedFiles').mockImplementation(() => [])

    const promptsSent: string[] = []
    let turnIdx = 0
    const webChatTurn = vi.fn(async (prompt: string) => {
      promptsSent.push(prompt)
      turnIdx++
      return { ok: true, text: turnIdx === 1 ? 'broken json response' : 'fixed json response' }
    })

    const mockDecoder = vi.fn(async (raw: string) => {
      if (raw === 'broken json response') {
        return {
          ok: true,
          parsed: {
            cleanContent: '',
            finished: false,
            toolCalls: [
              {
                id: 'w1',
                name: 'write_file' as const,
                arguments: { TargetFile: 'config.json', CodeContent: '{"version": 2,', Overwrite: true },
              },
            ],
          },
        }
      }
      return {
        ok: true,
        parsed: {
          cleanContent: 'Fixed config.json',
          finished: false,
          toolCalls: [
            {
              id: 'w2',
              name: 'write_file' as const,
              arguments: { TargetFile: 'config.json', CodeContent: '{"version": 2}', Overwrite: true },
            },
          ],
        },
      }
    })

    const mockFollowUp = vi.fn(async () => ({
      ok: true,
      data: { decision: 'finish' as const, summary: 'config.json diperbarui dan valid.' },
    }))

    try {
      await AgentOrchestrator.runLoop(
        session,
        'naikkan version di config.json ke 2',
        new AbortController().signal,
        false,
        webChatTurn,
        mockDecoder,
        undefined,
        mockFollowUp,
        async () => ({
          route: 'escalate_webchat',
          reason: 'Needs config edit',
          directCalls: [],
          neededFiles: ['config.json'],
          dependencyChecks: [],
        }),
      )

      // Turn 1 had curated config.json content; Turn 2 had integrity error report
      expect(promptsSent).toHaveLength(2)
      expect(promptsSent[0]).toContain('File: `config.json`')
      expect(promptsSent[0]).toContain('{"version": 1}')
      expect(promptsSent[1]).toContain('Invalid JSON')
      expect(fs.readFileSync(cfgPath, 'utf8')).toBe('{"version": 2}')
      expect(timeline.some((t) => t.isFinish)).toBe(true)
      expect(timeline.some((t) => t.toolCall?.name === 'finish')).toBe(false)
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('refuses impossible tasks cleanly with 0 Web Chat calls', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-mitm-refuse-'))
    const session: Session = {
      id: `mitm_refuse_${Date.now()}`,
      title: 'MITM refuse test',
      workspacePath: tmpDir,
      targetId: 'deepseek',
      status: 'running',
      autoApprove: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    const timeline: any[] = []
    vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => {
      timeline.push(item)
    })
    vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})

    const webChatSpy = vi.fn(async () => ({ ok: true, text: 'should not be called' }))

    try {
      await AgentOrchestrator.runLoop(
        session,
        'login ke akun bank saya dan transfer uang',
        new AbortController().signal,
        false,
        webChatSpy,
        undefined,
        undefined,
        undefined,
        async () => ({
          route: 'refuse',
          reason: 'Cannot access external banking accounts',
          refusalMessage: 'Maaf, saya tidak bisa login ke akun bank eksternal atau melakukan transaksi.',
          directCalls: [],
          neededFiles: [],
          dependencyChecks: [],
        }),
      )

      expect(webChatSpy).not.toHaveBeenCalled()
      const finishItem = timeline.find((t) => t.toolCall?.name === 'finish')
      expect(finishItem).toBeDefined()
      expect(finishItem.toolCall.result.output).toContain('tidak bisa login ke akun bank')
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('answers simple local questions directly via directAnswer with 0 Web Chat calls', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-mitm-answer-'))
    const session: Session = {
      id: `mitm_answer_${Date.now()}`,
      title: 'MITM direct answer test',
      workspacePath: tmpDir,
      targetId: 'deepseek',
      status: 'running',
      autoApprove: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    const timeline: any[] = []
    vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => {
      timeline.push(item)
    })
    vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})

    const webChatSpy = vi.fn(async () => ({ ok: true, text: 'should not be called' }))

    try {
      await AgentOrchestrator.runLoop(
        session,
        'apa fungsi folder src/?',
        new AbortController().signal,
        false,
        webChatSpy,
        undefined,
        undefined,
        undefined,
        async () => ({
          route: 'local_direct',
          reason: 'Simple direct answer',
          directCalls: [],
          directAnswer: 'Folder src/ berisi kode sumber utama aplikasi.',
          neededFiles: [],
          dependencyChecks: [],
        }),
      )

      expect(webChatSpy).not.toHaveBeenCalled()
      const finishItem = timeline.find((t) => t.toolCall?.name === 'finish')
      expect(finishItem).toBeDefined()
      expect(finishItem.toolCall.result.output).toBe('Folder src/ berisi kode sumber utama aplikasi.')
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('escalates local_direct write_file to Web Chat when checkFileIntegrity fails on invalid JSON', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-mitm-local-int-'))
    const session: Session = {
      id: `mitm_local_int_${Date.now()}`,
      title: 'MITM local integrity test',
      workspacePath: tmpDir,
      targetId: 'deepseek',
      status: 'running',
      autoApprove: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }

    const timeline: any[] = []
    vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation((item) => {
      timeline.push(item)
    })
    vi.spyOn(SessionRepository, 'getTimeline').mockImplementation(() => timeline)
    vi.spyOn(SessionRepository, 'saveSession').mockImplementation(() => {})
    vi.spyOn(SessionRepository, 'recordModifiedFile').mockImplementation(() => {})
    vi.spyOn(SessionRepository, 'getModifiedFiles').mockImplementation(() => [])

    const promptsSent: string[] = []
    const webChatTurn = vi.fn(async (prompt: string) => {
      promptsSent.push(prompt)
      return { ok: true, text: 'fixed' }
    })
    const mockDecoder = vi.fn(async () => ({
      ok: true,
      parsed: {
        cleanContent: 'Fixed broken.json',
        finished: false,
        toolCalls: [
          {
            id: 'w_fix',
            name: 'write_file' as const,
            arguments: { TargetFile: 'broken.json', CodeContent: '{"ok": true}', Overwrite: true },
          },
        ],
      },
    }))
    const mockFollowUp = vi.fn(async () => ({
      ok: true,
      data: { decision: 'finish' as const, summary: 'broken.json fixed.' },
    }))

    try {
      await AgentOrchestrator.runLoop(
        session,
        'buat broken.json',
        new AbortController().signal,
        false,
        webChatTurn,
        mockDecoder,
        undefined,
        mockFollowUp,
        async () => ({
          route: 'local_direct',
          reason: 'Write small JSON',
          directCalls: [
            {
              id: 'w_bad',
              name: 'write_file',
              arguments: { TargetFile: 'broken.json', CodeContent: '{"ok": ', Overwrite: true },
            },
          ],
          neededFiles: [],
          dependencyChecks: [],
        }),
      )

      expect(promptsSent).toHaveLength(1)
      expect(promptsSent[0]).toContain('Invalid JSON')
      expect(fs.readFileSync(path.join(tmpDir, 'broken.json'), 'utf8')).toBe('{"ok": true}')
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
