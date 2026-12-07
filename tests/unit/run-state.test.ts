import { describe, it, expect, afterEach } from 'vitest'
import {
  initRunState,
  loadRunState,
  saveRunState,
  updateRunState,
  clearRunState,
  recordFilesRead,
  recordFilesModified,
  recordCommand,
  recordOpenError,
  compactRunState,
} from '../../src/main/services/agent/run-state'

const ids: string[] = []
function newId(): string {
  const id = `run_state_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  ids.push(id)
  return id
}

afterEach(() => {
  for (const id of ids.splice(0)) clearRunState(id)
})

describe('run-state', () => {
  it('initializes a task and records it durably', () => {
    const id = newId()
    const state = initRunState(id, 'Implement retry support')
    expect(state.task).toBe('Implement retry support')
    expect(state.status).toBe('running')
    expect(loadRunState(id).task).toBe('Implement retry support')
  })

  it('records files, commands and errors through updateRunState', () => {
    const id = newId()
    initRunState(id, 'task')
    updateRunState(id, (state) => {
      recordFilesRead(state, '/ws/a.ts', 'abc')
      recordFilesModified(state, '/ws/b.ts')
      recordCommand(state, 'npm test', 0)
      recordOpenError(state, 'run_command: failed')
      state.nextStep = 'rerun tests'
    })
    const loaded = loadRunState(id)
    expect(loaded.filesRead).toEqual([{ path: '/ws/a.ts', sha: 'abc' }])
    expect(loaded.filesModified).toEqual(['/ws/b.ts'])
    expect(loaded.commands).toEqual([{ command: 'npm test', exitCode: 0 }])
    expect(loaded.openErrors[0]).toContain('failed')
    expect(loaded.nextStep).toBe('rerun tests')
  })

  it('does not duplicate modified files and re-reads update the sha', () => {
    const id = newId()
    initRunState(id, 'task')
    updateRunState(id, (state) => {
      recordFilesModified(state, '/ws/a.ts')
      recordFilesModified(state, '/ws/a.ts')
      recordFilesRead(state, '/ws/b.ts', 'one')
      recordFilesRead(state, '/ws/b.ts', 'two')
    })
    const loaded = loadRunState(id)
    expect(loaded.filesModified).toEqual(['/ws/a.ts'])
    expect(loaded.filesRead).toEqual([{ path: '/ws/b.ts', sha: 'two' }])
  })

  it('compacts oversized fields', () => {
    const state = initRunState(newId(), 'x'.repeat(5_000))
    state.facts = Array.from({ length: 40 }, (_, i) => `fact ${i}`)
    state.commands = Array.from({ length: 40 }, (_, i) => ({ command: `cmd ${i}` }))
    const compacted = compactRunState(state)
    expect(compacted.task.length).toBe(2_000)
    expect(compacted.facts.length).toBe(20)
    expect(compacted.commands.length).toBe(15)
  })

  it('persists an updated status and resets on clear', () => {
    const id = newId()
    initRunState(id, 'task')
    saveRunState({ ...loadRunState(id), status: 'done' })
    expect(loadRunState(id).status).toBe('done')
    clearRunState(id)
    expect(loadRunState(id).status).toBe('idle')
    expect(loadRunState(id).task).toBe('')
  })
})
