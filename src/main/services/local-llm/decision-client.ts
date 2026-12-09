import { getApiKey } from '../agent/ai-settings'

export const DEFAULT_GEMINI_DECISION_MODEL = 'gemini-decision-1'
const GEMINI_DECISIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/decisions'
const DEFAULT_DECISION_TIMEOUT_MS = 15_000

export type DecisionQuestion =
  | {
      type: 'noul'
      instructions: string
    }
  | {
      type: 'choice'
      instructions: string
      criteria: Record<string, string>
    }
  | {
      type: 'score'
      instructions: string
      criteria: string[]
    }

export interface DecisionAnswer {
  type: 'noul' | 'choice' | 'score'
  noul?: number
  choice?: string
  score?: number
  probabilities?: Record<string, number>
  legend?: Record<string, string>
  confidence: number
}

export interface DecisionUsage {
  total_tokens?: number
  total_input_tokens?: number
  total_output_tokens?: number
}

export interface DecisionRequest {
  input: string
  questions: Record<string, DecisionQuestion>
  model?: string
  geminiApiKey?: string
  timeoutMs?: number
  signal?: AbortSignal
  /** Injectable fetch for unit tests. */
  fetchImpl?: typeof fetch
}

export interface DecisionResult {
  ok: boolean
  answers?: Record<string, DecisionAnswer>
  usage?: DecisionUsage
  statusCode?: number
  error?: string
  durationMs: number
}

export async function callGeminiDecision(request: DecisionRequest): Promise<DecisionResult> {
  const startedAt = Date.now()
  if (!request.questions || Object.keys(request.questions).length === 0) {
    return { ok: false, error: 'No decision questions provided', durationMs: 0 }
  }

  let apiKey = request.geminiApiKey || process.env.GEMINI_API_KEY || ''
  if (!apiKey) {
    try {
      apiKey = (await getApiKey('google')) || ''
    } catch {
      apiKey = ''
    }
  }
  if (!apiKey) {
    return { ok: false, error: 'No Gemini API key configured', durationMs: Date.now() - startedAt }
  }

  const timeoutMs = request.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  request.signal?.addEventListener('abort', onAbort, { once: true })

  const doFetch = request.fetchImpl ?? fetch
  try {
    const resp = await doFetch(GEMINI_DECISIONS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: request.model || DEFAULT_GEMINI_DECISION_MODEL,
        input: request.input,
        questions: request.questions,
      }),
    })

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '')
      return {
        ok: false,
        statusCode: resp.status,
        error: `Gemini Decision API HTTP ${resp.status}${errText ? `: ${errText.slice(0, 200)}` : ''}`,
        durationMs: Date.now() - startedAt,
      }
    }

    const json = (await resp.json()) as {
      answers?: Record<string, DecisionAnswer>
      usage?: DecisionUsage
    }
    if (!json.answers || typeof json.answers !== 'object') {
      return {
        ok: false,
        error: 'Gemini Decision API returned no answers',
        durationMs: Date.now() - startedAt,
      }
    }

    return {
      ok: true,
      answers: json.answers,
      usage: json.usage,
      durationMs: Date.now() - startedAt,
    }
  } catch (err: any) {
    return {
      ok: false,
      error: err?.name === 'AbortError' ? 'Gemini Decision API request aborted/timed out' : err?.message || String(err),
      durationMs: Date.now() - startedAt,
    }
  } finally {
    clearTimeout(timer)
    request.signal?.removeEventListener('abort', onAbort)
  }
}
