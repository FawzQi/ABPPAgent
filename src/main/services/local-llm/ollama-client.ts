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

export interface OllamaToolDefinition {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

export interface OllamaNativeToolCall {
  name: string
  arguments: Record<string, unknown>
}

export interface OllamaToolsRequest {
  messages: OllamaChatMessage[]
  tools: OllamaToolDefinition[]
  config?: OllamaConfig
  signal?: AbortSignal
  /** Injectable fetch for unit tests. */
  fetchImpl?: typeof fetch
}

export interface OllamaToolsResult {
  ok: boolean
  content: string
  toolCalls: OllamaNativeToolCall[]
  error?: string
  durationMs: number
}

/**
 * Fallback parser for raw LFM3 native XML tool calls if any leak into `message.content`:
 *   <tool_call><function=name><parameter=key>value</parameter></function></tool_call>
 */
export function parseLfmXmlToolCalls(text: string): OllamaNativeToolCall[] {
  if (!text || !text.includes('<tool_call>')) return []
  const results: OllamaNativeToolCall[] = []
  const callRe = /<tool_call>([\s\S]*?)<\/tool_call>/gi
  let callMatch: RegExpExecArray | null
  while ((callMatch = callRe.exec(text)) !== null) {
    const inner = callMatch[1]
    const fnMatch = /<function=([^>\s]+)>([\s\S]*?)<\/function>/i.exec(inner)
    if (!fnMatch) continue
    const name = fnMatch[1].trim()
    const body = fnMatch[2]
    const args: Record<string, unknown> = {}
    const paramRe = /<parameter=([^>\s]+)>([\s\S]*?)<\/parameter>/gi
    let paramMatch: RegExpExecArray | null
    while ((paramMatch = paramRe.exec(body)) !== null) {
      const key = paramMatch[1].trim()
      const rawVal = paramMatch[2].trim()
      if (/^(?:true|false|-?\d+(?:\.\d+)?|\[[\s\S]*\]|\{[\s\S]*\})$/.test(rawVal)) {
        try {
          args[key] = JSON.parse(rawVal)
          continue
        } catch {}
      }
      args[key] = rawVal
    }
    if (name) results.push({ name, arguments: args })
  }
  return results
}

/**
 * Call Ollama `/api/chat` using the native `tools` parameter so LFM3 uses its
 * built-in XML tool-calling renderer & parser (`renderer: lfm3`, `parser: lfm3`).
 */
export async function chatWithTools(
  request: OllamaToolsRequest,
): Promise<OllamaToolsResult> {
  const startedAt = Date.now()
  const resolved = resolveOllamaConfig(request.config)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), resolved.timeoutMs)
  const onAbort = () => controller.abort()
  request.signal?.addEventListener('abort', onAbort, { once: true })

  const doFetch = request.fetchImpl ?? fetch
  try {
    const resp = await doFetch(`${resolved.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: resolved.model,
        stream: false,
        think: false,
        keep_alive: resolved.keepAlive,
        options: {
          temperature: 0.1,
          repeat_penalty: 1.1,
          top_k: 50,
          top_p: 1,
          num_ctx: resolved.numCtx,
        },
        messages: request.messages,
        tools: request.tools,
      }),
    })

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '')
      return {
        ok: false,
        content: '',
        toolCalls: [],
        error: `Ollama HTTP ${resp.status}${errText ? `: ${errText.slice(0, 200)}` : ''}`,
        durationMs: Date.now() - startedAt,
      }
    }

    const body = (await resp.json()) as {
      message?: {
        content?: string
        tool_calls?: Array<{
          function?: { name?: string; arguments?: Record<string, unknown> | string }
        }>
      }
    }

    const content = (body.message?.content ?? '').trim()
    const toolCalls: OllamaNativeToolCall[] = []
    for (const tc of body.message?.tool_calls ?? []) {
      const name = tc?.function?.name?.trim()
      if (!name) continue
      let args: Record<string, unknown> = {}
      const rawArgs = tc.function?.arguments
      if (rawArgs && typeof rawArgs === 'object') {
        args = rawArgs
      } else if (typeof rawArgs === 'string' && rawArgs.trim()) {
        try {
          const parsed = JSON.parse(rawArgs)
          if (parsed && typeof parsed === 'object') args = parsed as Record<string, unknown>
        } catch {}
      }
      toolCalls.push({ name, arguments: args })
    }

    if (toolCalls.length === 0 && content.includes('<tool_call>')) {
      toolCalls.push(...parseLfmXmlToolCalls(content))
    }

    return {
      ok: true,
      content: content.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '').trim(),
      toolCalls,
      durationMs: Date.now() - startedAt,
    }
  } catch (err: any) {
    return {
      ok: false,
      content: '',
      toolCalls: [],
      error: err?.name === 'AbortError' ? 'Ollama request timed out or aborted' : (err?.message || 'Ollama request failed'),
      durationMs: Date.now() - startedAt,
    }
  } finally {
    clearTimeout(timer)
    request.signal?.removeEventListener('abort', onAbort)
  }
}
