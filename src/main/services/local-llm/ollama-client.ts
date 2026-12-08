export interface OllamaConfig {
  baseUrl?: string
  model?: string
  timeoutMs?: number
  keepAlive?: string
  numCtx?: number
}

export interface OllamaChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface OllamaStructuredRequest {
  messages: OllamaChatMessage[]
  schema: Record<string, unknown>
  config?: OllamaConfig
  signal?: AbortSignal
}

export interface OllamaStructuredResult<T> {
  ok: boolean
  data?: T
  raw?: string
  error?: string
  durationMs: number
}

export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
export const DEFAULT_OLLAMA_MODEL = 'qwen2.5:3b'
const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_KEEP_ALIVE = '2m'
const DEFAULT_NUM_CTX = 8192

export function resolveOllamaConfig(config?: OllamaConfig): Required<OllamaConfig> {
  return {
    baseUrl: (config?.baseUrl || process.env.OLLAMA_HOST || DEFAULT_OLLAMA_BASE_URL).replace(/\/+$/, ''),
    model: config?.model || process.env.ABPP_LOCAL_MODEL || DEFAULT_OLLAMA_MODEL,
    timeoutMs: config?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    keepAlive: config?.keepAlive ?? DEFAULT_KEEP_ALIVE,
    numCtx: config?.numCtx ?? DEFAULT_NUM_CTX,
  }
}

export function isLfmModel(model?: string): boolean {
  return /^lfm/i.test((model || DEFAULT_OLLAMA_MODEL).trim())
}

export async function checkOllamaHealth(
  config?: OllamaConfig,
  signal?: AbortSignal,
): Promise<{ ok: boolean; models: string[]; hasTargetModel: boolean; error?: string }> {
  const resolved = resolveOllamaConfig(config)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.min(resolved.timeoutMs, 3_000))
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const resp = await fetch(`${resolved.baseUrl}/api/tags`, {
      method: 'GET',
      signal: controller.signal,
    })
    if (!resp.ok) {
      return { ok: false, models: [], hasTargetModel: false, error: `HTTP ${resp.status}` }
    }
    const body = (await resp.json()) as { models?: { name?: string }[] }
    const models = (body.models ?? []).map((m) => m.name ?? '').filter(Boolean)
    const targetPrefix = resolved.model.split(':')[0]
    const hasTargetModel = models.some(
      (name) => name === resolved.model || name === `${targetPrefix}:latest` || name.startsWith(`${targetPrefix}:`),
    )
    return { ok: true, models, hasTargetModel }
  } catch (err: any) {
    return {
      ok: false,
      models: [],
      hasTargetModel: false,
      error: err?.message || 'Ollama unreachable',
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

export async function chatStructured<T>(
  request: OllamaStructuredRequest,
): Promise<OllamaStructuredResult<T>> {
  const startedAt = Date.now()
  const resolved = resolveOllamaConfig(request.config)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), resolved.timeoutMs)
  const onAbort = () => controller.abort()
  request.signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const resp = await fetch(`${resolved.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: resolved.model,
        stream: false,
        think: false,
        keep_alive: resolved.keepAlive,
        options: {
          temperature: 0,
          num_ctx: resolved.numCtx,
        },
        messages: request.messages,
        format: request.schema,
      }),
    })

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '')
      return {
        ok: false,
        error: `Ollama HTTP ${resp.status}${errText ? `: ${errText.slice(0, 200)}` : ''}`,
        durationMs: Date.now() - startedAt,
      }
    }

    const body = (await resp.json()) as { message?: { content?: string } }
    const raw = body.message?.content?.trim() ?? ''
    if (!raw) {
      return {
        ok: false,
        error: 'Empty response from Ollama',
        durationMs: Date.now() - startedAt,
      }
    }

    const parsed = JSON.parse(raw) as T
    return {
      ok: true,
      data: parsed,
      raw,
      durationMs: Date.now() - startedAt,
    }
  } catch (err: any) {
    return {
      ok: false,
      error: err?.name === 'AbortError' ? 'Ollama request timed out or aborted' : (err?.message || 'Ollama request failed'),
      durationMs: Date.now() - startedAt,
    }
  } finally {
    clearTimeout(timer)
    request.signal?.removeEventListener('abort', onAbort)
  }
}
