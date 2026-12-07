import path from 'node:path'
import type { RunState, RunTodo } from '@shared/types'
import { getStorageDir, readJsonSafe, writeJsonAtomic } from '../db/database'

const DEFAULT_STATE = (sessionId: string): RunState => ({
  sessionId,
  task: '',
  todo: [],
  facts: [],
  filesRead: [],
  filesModified: [],
  commands: [],
  openErrors: [],
  nextStep: '',
  turn: 0,
  status: 'idle',
  updatedAt: Date.now(),
})

function filePath(sessionId: string): string {
  return path.join(getStorageDir(), `run_${sessionId}.json`)
}

export function loadRunState(sessionId: string): RunState {
  return readJsonSafe<RunState>(filePath(sessionId), DEFAULT_STATE(sessionId))
}

export function saveRunState(state: RunState): RunState {
  const next: RunState = { ...state, updatedAt: Date.now() }
  writeJsonAtomic(filePath(state.sessionId), next)
  return next
}

export function updateRunState(
  sessionId: string,
  updater: (state: RunState) => void,
): RunState {
  const state = loadRunState(sessionId)
  updater(state)
  return saveRunState(compactRunState(state))
}

export function clearRunState(sessionId: string): void {
  try {
    writeJsonAtomic(filePath(sessionId), DEFAULT_STATE(sessionId))
  } catch {
    // ignore
  }
}

export function initRunState(sessionId: string, task: string): RunState {
  const existing = loadRunState(sessionId)
  const state: RunState = {
    ...existing,
    task: task.trim(),
    status: 'running',
    turn: 0,
    updatedAt: Date.now(),
  }
  return saveRunState(state)
}

export function recordTodo(state: RunState, todo: RunTodo[]): void {
  state.todo = todo.slice(0, 50)
}

export function recordFilesRead(state: RunState, absPath: string, sha?: string): void {
  if (!state.filesRead.some((f) => f.path === absPath)) {
    state.filesRead.push({ path: absPath, sha })
  } else if (sha) {
    const entry = state.filesRead.find((f) => f.path === absPath)
    if (entry) entry.sha = sha
  }
  state.filesRead = state.filesRead.slice(-50)
}

export function recordFilesModified(state: RunState, absPath: string): void {
  if (!state.filesModified.includes(absPath)) state.filesModified.push(absPath)
  state.filesModified = state.filesModified.slice(-50)
}

export function recordCommand(state: RunState, command: string, exitCode?: number): void {
  state.commands.push({ command, exitCode })
  state.commands = state.commands.slice(-20)
}

export function recordOpenError(state: RunState, error: string): void {
  state.openErrors.push(error)
  state.openErrors = state.openErrors.slice(-10)
}

export function clearOpenError(state: RunState, hint: string): void {
  state.openErrors = state.openErrors.filter((error) => !error.includes(hint))
}

/** Keep the durable state bounded so it cannot grow without limit. */
export function compactRunState(state: RunState): RunState {
  return {
    ...state,
    task: state.task.slice(0, 2_000),
    facts: state.facts.slice(-20).map((f) => f.slice(0, 400)),
    filesRead: state.filesRead.slice(-30),
    filesModified: state.filesModified.slice(-30),
    commands: state.commands.slice(-15).map((c) => ({ ...c, command: c.command.slice(0, 300) })),
    openErrors: state.openErrors.slice(-8).map((e) => e.slice(0, 600)),
    nextStep: state.nextStep.slice(0, 600),
  }
}
