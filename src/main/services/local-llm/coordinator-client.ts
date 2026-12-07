import {
  chatStructured,
  type OllamaChatMessage,
  type OllamaConfig,
  type OllamaStructuredResult,
} from './ollama-client'
import { getApiKey } from '../agent/ai-settings'

export type CoordinatorBackend = 'auto' | 'gemini' | 'ollama'

export interface CoordinatorConfig {
  backend?: CoordinatorBackend
  geminiModel?: string
  geminiApiKey?: string
  ollama?: OllamaConfig
  timeoutMs?: number
}

export interface CoordinatorStructuredRequest {
  messages: OllamaChatMessage[]
  schema: Record<string, unknown>
  config?: CoordinatorConfig
  signal?: AbortSignal
  /** Injectable fetch for unit tests. */
  fetchImpl?: typeof fetch
  /** Injectable ollama structured caller for unit tests. */
  ollamaChatFn?: typeof chatStructured
}

export interface CoordinatorStructuredResult<T> extends OllamaStructuredResult<T> {
  provider?: 'gemini' | 'ollama'
  model?: string
  fallbackUsed?: boolean
}

export const DEFAULT_GEMINI_COORDINATOR_MODEL = 'gemini-3.5-flash-lite'
export const GEMINI_ROUND_ROBIN_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
] as const

let geminiRoundRobinIdx = 0

export function _resetGeminiRoundRobinForTests(): void {
  geminiRoundRobinIdx = 0
}

export function resolveGeminiCandidateOrder(explicitModel?: string): string[] {
  const override = (explicitModel || '').trim()
  if (override) return [override]
  const pool = GEMINI_ROUND_ROBIN_MODELS
  const start = geminiRoundRobinIdx++ % pool.length
  const ordered: string[] = []
  for (let i = 0; i < pool.length; i++) {
    ordered.push(pool[(start + i) % pool.length])
  }
  return ordered
}

function isRetryableGeminiFailure(res: { statusCode?: number; error?: string }): boolean {
  if (res.statusCode === 400 || res.statusCode === 401 || res.statusCode === 403) return false
  if (res.statusCode === 429 || res.statusCode === 503 || res.statusCode === 500 || res.statusCode === 404) {
    return true
  }
  const err = (res.error || '').toLowerCase()
  return /429|503|500|404|timeout|aborted|rate|quota|exhausted|unavailable/.test(err)
}
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models'
const DEFAULT_COORDINATOR_TIMEOUT_MS = 30_000

/**
 * Strip JSON-Schema keywords unsupported by Gemini's OpenAPI-subset responseSchema
 * (e.g. `additionalProperties`, `$schema`) while preserving structure.
 */
export function toGeminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (typeof schema.type === 'string') out.type = schema.type.toUpperCase()
  if (typeof schema.description === 'string') out.description = schema.description
  if (Array.isArray(schema.enum)) {
    const nonEmpty = schema.enum.filter((v) => v !== '')
    if (nonEmpty.length > 0) out.enum = nonEmpty
  }
  if (Array.isArray(schema.required)) out.required = schema.required
  if (schema.properties && typeof schema.properties === 'object') {
    const props: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(schema.properties as Record<string, unknown>)) {
      if (v && typeof v === 'object') {
        props[k] = toGeminiSchema(v as Record<string, unknown>)
      }
    }
    out.properties = props
  }
  if (schema.items && typeof schema.items === 'object') {
    out.items = toGeminiSchema(schema.items as Record<string, unknown>)
  }
  return out
}

async function callGeminiStructured<T>(
  request: CoordinatorStructuredRequest,
  apiKey: string,
  model: string,
): Promise<CoordinatorStructuredResult<T> & { statusCode?: number }> {
  const startedAt = Date.now()
  const timeoutMs = request.config?.timeoutMs ?? DEFAULT_COORDINATOR_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  request.signal?.addEventListener('abort', onAbort, { once: true })

  const systemTexts: string[] = []
  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = []
  for (const msg of request.messages) {
    if (msg.role === 'system') {
      systemTexts.push(msg.content)
    } else {
      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: msg.content }],
      })
    }
  }

  const cleanModel = model.replace(/^models\//, '')
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`
  const body: Record<string, unknown> = {
    contents: contents.length > 0 ? contents : [{ role: 'user', parts: [{ text: '' }] }],
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: toGeminiSchema(request.schema),
    },
  }
  if (systemTexts.length > 0) {
    body.systemInstruction = { parts: [{ text: systemTexts.join('\n\n') }] }
  }

  const doFetch = request.fetchImpl ?? fetch
  try {
    const resp = await doFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(body),
    })

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '')
      return {
        ok: false,
        statusCode: resp.status,
        error: `Gemini API HTTP ${resp.status}${errText ? `: ${errText.slice(0, 200)}` : ''}`,
        provider: 'gemini',
        durationMs: Date.now() - startedAt,
      }
    }

    const json = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
    }
    const raw = (json.candidates?.[0]?.content?.parts ?? [])
      .map((p) => p.text ?? '')
      .join('')
      .trim()

    if (!raw) {
      return {
        ok: false,
        error: 'Gemini API returned empty content',
        provider: 'gemini',
        durationMs: Date.now() - startedAt,
      }
    }

    try {
      const data = JSON.parse(raw) as T
      return {
        ok: true,
        data,
        raw,
        provider: 'gemini',
        model,
        fallbackUsed: false,
        durationMs: Date.now() - startedAt,
      }
    } catch (parseErr: any) {
      return {
        ok: false,
        raw,
        error: `Invalid JSON from Gemini API: ${parseErr?.message || String(parseErr)}`,
        provider: 'gemini',
        durationMs: Date.now() - startedAt,
      }
    }
  } catch (err: any) {
    return {
      ok: false,
      error: err?.name === 'AbortError' ? 'Gemini API request aborted/timed out' : err?.message || String(err),
      provider: 'gemini',
      durationMs: Date.now() - startedAt,
    }
  } finally {
    clearTimeout(timer)
    request.signal?.removeEventListener('abort', onAbort)
  }
}

export async function coordinatorChatStructured<T>(
  request: CoordinatorStructuredRequest,
): Promise<CoordinatorStructuredResult<T>> {
  const backend: CoordinatorBackend =
    request.config?.backend ??
    ((process.env.ABPP_COORDINATOR_BACKEND as CoordinatorBackend | undefined) || 'auto')

  const ollamaFn = request.ollamaChatFn ?? chatStructured

  if (backend !== 'ollama') {
    let apiKey = request.config?.geminiApiKey || process.env.GEMINI_API_KEY || ''
    if (!apiKey) {
      try {
        apiKey = (await getApiKey('google')) || ''
      } catch {
        apiKey = ''
      }
    }

    if (apiKey) {
      const explicitModel = request.config?.geminiModel || process.env.ABPP_COORDINATOR_MODEL
      const candidates = resolveGeminiCandidateOrder(explicitModel)
      let lastGeminiRes: (CoordinatorStructuredResult<T> & { statusCode?: number }) | null = null

      for (let i = 0; i < candidates.length; i++) {
        const model = candidates[i]
        const geminiRes = await callGeminiStructured<T>(request, apiKey, model)
        if (geminiRes.ok && geminiRes.data !== undefined) {
          return {
            ...geminiRes,
            model,
            fallbackUsed: i > 0,
          }
        }
        lastGeminiRes = geminiRes
        if (request.signal?.aborted || !isRetryableGeminiFailure(geminiRes)) {
          break
        }
      }

      if (backend === 'gemini') {
        return lastGeminiRes ?? {
          ok: false,
          error: 'All Gemini coordinator models failed.',
          provider: 'gemini',
          durationMs: 0,
        }
      }
      // backend === 'auto': seamlessly fall back to local Ollama (qwen2.5:3b)
      const ollamaRes = await ollamaFn<T>({
        messages: request.messages,
        schema: request.schema,
        config: request.config?.ollama,
        signal: request.signal,
      })
      return {
        ...ollamaRes,
        provider: 'ollama',
        fallbackUsed: true,
      }
    }

    if (backend === 'gemini') {
      return {
        ok: false,
        error: 'Google AI Studio API key is not configured.',
        provider: 'gemini',
        durationMs: 0,
      }
    }
  }

  const ollamaRes = await ollamaFn<T>({
    messages: request.messages,
    schema: request.schema,
    config: request.config?.ollama,
    signal: request.signal,
  })
  return {
    ...ollamaRes,
    provider: 'ollama',
    fallbackUsed: false,
  }
}
