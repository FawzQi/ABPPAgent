import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { getStorageDir } from '../db/database'

export interface RunLogResult {
  name: string
  isError?: boolean
  errorCode?: string
  outputChars: number
}

export interface RunLogEntry {
  ts: string
  sessionId: string
  turn: number
  event: 'response' | 'tools' | 'finish' | 'abort' | 'error'
  promptChars?: number
  promptHash?: string
  rawChars?: number
  toolCalls?: string[]
  results?: RunLogResult[]
  durationMs?: number
  errorClass?: string
  truncated?: boolean
  finished?: boolean
}

/** Stable, non-reversible prompt fingerprint for correlating turns. */
export function hashPrompt(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)
}

export function getRunLogPath(sessionId: string): string {
  const safe = sessionId.replace(/[^A-Za-z0-9_-]/g, '_')
  return path.join(getStorageDir(), `runlog_${safe}.jsonl`)
}

/** Append one JSONL trace entry. Logging must never break the agent loop. */
export function appendRunLog(entry: RunLogEntry): void {
  try {
    fs.appendFileSync(getRunLogPath(entry.sessionId), `${JSON.stringify(entry)}\n`, 'utf-8')
  } catch {
    // best-effort observability only
  }
}

export function readRunLog(sessionId: string): RunLogEntry[] {
  try {
    const raw = fs.readFileSync(getRunLogPath(sessionId), 'utf-8')
    return raw
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as RunLogEntry)
  } catch {
    return []
  }
}

/** Copyable, human-readable trace for the diagnostics panel. */
export function formatRunLog(sessionId: string): string {
  return readRunLog(sessionId)
    .map((entry) => {
      const parts = [`#${entry.turn}`, entry.event, entry.ts]
      if (entry.promptChars !== undefined) parts.push(`prompt=${entry.promptChars}c/${entry.promptHash}`)
      if (entry.rawChars !== undefined) parts.push(`raw=${entry.rawChars}c`)
      if (entry.toolCalls?.length) parts.push(`calls=[${entry.toolCalls.join(',')}]`)
      if (entry.durationMs !== undefined) parts.push(`${entry.durationMs}ms`)
      if (entry.truncated) parts.push('truncated')
      if (entry.errorClass) parts.push(`error=${entry.errorClass}`)
      return parts.join(' ')
    })
    .join('\n')
}

export function clearRunLog(sessionId: string): void {
  try {
    fs.rmSync(getRunLogPath(sessionId), { force: true })
  } catch {
    // ignore
  }
}
