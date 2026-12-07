import { describe, it, expect } from 'vitest'
import { ProcessRunner } from '../../src/main/services/tools/runner'

describe('ProcessRunner', () => {
  const runner = new ProcessRunner()

  it('rejects empty or undefined command line cleanly', async () => {
    // @ts-ignore test invalid input
    const res = await runner.run('call_1', undefined, { cwd: process.cwd() })
    expect(res.isError).toBe(true)
    expect(res.exitCode).toBe(1)
    expect(res.output).toContain('No valid CommandLine specified')
  })

  it('executes a basic command successfully', async () => {
    const res = await runner.run('call_2', 'echo "hello runner"', { cwd: process.cwd() })
    expect(res.isError).toBe(false)
    expect(res.exitCode).toBe(0)
    expect(res.output.trim()).toBe('hello runner')
  })

  it('streams chunks via onChunk callback', async () => {
    const chunks: string[] = []
    const res = await runner.run('call_3', 'echo "stream chunk"', {
      cwd: process.cwd(),
      onChunk: (chunk) => chunks.push(chunk),
    })
    expect(res.isError).toBe(false)
    expect(chunks.join('')).toContain('stream chunk')
  })

  it('aborts a running command and resolves promptly', async () => {
    const controller = new AbortController()
    const started = Date.now()
    const promise = runner.run('call_abort', 'sleep 5', {
      cwd: process.cwd(),
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 100)
    const res = await promise
    expect(Date.now() - started).toBeLessThan(2000)
    expect(res.isError).toBe(true)
    expect(res.output).toContain('aborted')
  })

  it('resolves immediately when already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const res = await runner.run('call_pre_abort', 'sleep 5', {
      cwd: process.cwd(),
      signal: controller.signal,
    })
    expect(res.isError).toBe(true)
    expect(res.output).toContain('aborted')
  })
})
