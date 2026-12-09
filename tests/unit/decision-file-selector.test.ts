import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  callGeminiDecision,
  DEFAULT_GEMINI_DECISION_MODEL,
} from '../../src/main/services/local-llm/decision-client'
import {
  buildCompactSkeleton,
  rankCandidatesWithBm25,
  selectRelevantFilesWithDecision,
} from '../../src/main/services/agent/file-selector'

describe('gemini-decision-1 client and BM25 + skeleton file selector', () => {
  it('calls /v1beta/decisions with x-goog-api-key header and returns typed answers', async () => {
    const captured: { url?: string; headers?: Record<string, string>; body?: any } = {}
    const mockFetch = vi.fn(async (url: any, init: any) => {
      captured.url = String(url)
      captured.headers = init.headers
      captured.body = JSON.parse(init.body)
      return {
        ok: true,
        status: 200,
        json: async () => ({
          answers: {
            b1: { type: 'choice', choice: 'execute_now', probabilities: { execute_now: 0.96, ignore_usage: 0.04 }, confidence: 0.96 },
          },
          usage: { total_tokens: 140, total_input_tokens: 140, total_output_tokens: 0 },
        }),
      }
    }) as unknown as typeof fetch

    const res = await callGeminiDecision({
      input: 'Run tests now:\n```bash\nnpm test\n```',
      questions: {
        b1: {
          type: 'choice',
          instructions: 'Execute or ignore?',
          criteria: { execute_now: 'Run now', ignore_usage: 'Docs example' },
        },
      },
      geminiApiKey: 'test-key-123',
      fetchImpl: mockFetch,
    })

    expect(res.ok).toBe(true)
    expect(captured.url).toBe('https://generativelanguage.googleapis.com/v1beta/decisions')
    expect(captured.headers?.['x-goog-api-key']).toBe('test-key-123')
    expect(captured.body.model).toBe(DEFAULT_GEMINI_DECISION_MODEL)
    expect(res.answers?.b1.choice).toBe('execute_now')
    expect(res.usage?.total_output_tokens).toBe(0)
  })

  it('finds deep subfolder files by symbol and markdown docs via BM25 while keeping skeletons compact', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-file-sel-'))
    try {
      fs.mkdirSync(path.join(tmp, 'services/chatbot-worker/src'), { recursive: true })
      fs.mkdirSync(path.join(tmp, 'node_modules/fake'), { recursive: true })
      fs.writeFileSync(
        path.join(tmp, 'services/chatbot-worker/src/rerank.ts'),
        'export function rrfRerank(candidates: any[], topK: number) {\n  return candidates.slice(0, topK)\n}\n',
      )
      fs.writeFileSync(
        path.join(tmp, 'services/chatbot-worker/src/workersAI.ts'),
        'export async function askWorkersAI(prompt: string) {\n  return prompt\n}\n',
      )
      fs.writeFileSync(
        path.join(tmp, 'CHATBOT_SETUP.md'),
        '# Chatbot Setup\nRate limit: 15 requests / 60s.\nFallback: Workers AI.\n',
      )
      fs.writeFileSync(path.join(tmp, 'node_modules/fake/rerank.ts'), 'export function rrfRerank() {}')

      const ranked = rankCandidatesWithBm25(tmp, 'audit rrfRerank dan Workers AI di CHATBOT_SETUP.md', 10)
      const paths = ranked.map((c) => c.path)
      expect(paths).toContain('services/chatbot-worker/src/rerank.ts')
      expect(paths).toContain('services/chatbot-worker/src/workersAI.ts')
      expect(paths).toContain('CHATBOT_SETUP.md')
      expect(paths.some((p) => p.includes('node_modules'))).toBe(false)

      for (const c of ranked) {
        expect(c.skeleton.length).toBeLessThanOrEqual(555)
      }

      const hugeSkeleton = buildCompactSkeleton('big.ts', 'export const x = 1\n'.repeat(200), ['x'])
      expect(hugeSkeleton.length).toBeLessThanOrEqual(555)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('scores all BM25 candidates in 1 decision pass and filters by score + confidence', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-file-dec-'))
    try {
      fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
      fs.writeFileSync(path.join(tmp, 'src/rerank.ts'), 'export function rrfRerank() {}')
      fs.writeFileSync(path.join(tmp, 'src/workersAI.ts'), 'export function askWorkersAI() {}')
      fs.writeFileSync(path.join(tmp, 'src/unused.ts'), 'export function rrfHelperNoise() {}')

      const mockDecision = vi.fn(async (req: any) => {
        const keys = Object.keys(req.questions)
        expect(keys.length).toBe(3)
        const answers: Record<string, any> = {}
        for (const k of keys) {
          const instr = req.questions[k].instructions as string
          if (instr.includes('rerank.ts')) {
            answers[k] = { type: 'score', score: 2.9, confidence: 0.92 }
          } else if (instr.includes('workersAI.ts')) {
            answers[k] = { type: 'score', score: 2.4, confidence: 0.85 }
          } else {
            answers[k] = { type: 'score', score: 0.8, confidence: 0.9 }
          }
        }
        return { ok: true, answers, durationMs: 120 }
      })

      const res = await selectRelevantFilesWithDecision({
        userTask: 'periksa rrfRerank dan askWorkersAI',
        workspaceRoot: tmp,
        decisionFn: mockDecision,
      })

      expect(mockDecision).toHaveBeenCalledTimes(1)
      expect(res.ok).toBe(true)
      expect(res.files).toEqual(['src/rerank.ts', 'src/workersAI.ts'])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
