import { describe, it, expect, afterEach } from 'vitest'
import { ProcessManager } from '../../src/main/services/tools/process-manager'

function waitFor<T>(fn: () => T, predicate: (value: T) => boolean, timeoutMs = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const tick = () => {
      const value = fn()
      if (predicate(value)) return resolve(value)
      if (Date.now() - start > timeoutMs) return reject(new Error('timed out waiting for process'))
      setTimeout(tick, 50)
    }
    tick()
  })
}

describe('process manager', () => {
  afterEach(() => {
    ProcessManager.killAll()
    ProcessManager._resetForTest()
  })

  it('starts a process and captures its output', async () => {
    const proc = ProcessManager.start('node -e "console.log(\'hello-from-proc\')"', process.cwd(), 'greeter')
    expect(proc.id).toMatch(/^proc_/)

    const found = await waitFor(
      () => ProcessManager.read(proc.id, 50),
      (value) => Boolean(value.text && value.text.includes('hello-from-proc')),
    )
    expect(found.found).toBe(true)
    expect(found.text).toContain('hello-from-proc')
  })

  it('reports an unknown process id', () => {
    const found = ProcessManager.read('proc_missing')
    expect(found.found).toBe(false)
  })

  it('kills a long-running process', async () => {
    const proc = ProcessManager.start('node -e "setInterval(() => {}, 250)"', process.cwd(), 'sleeper')
    const killed = ProcessManager.kill(proc.id)
    expect(killed).toBe(true)

    const found = await waitFor(
      () => ProcessManager.read(proc.id, 20),
      (value) => value.process?.exitCode !== undefined,
    )
    expect(found.process!.exitCode).not.toBeUndefined()
  })
})
