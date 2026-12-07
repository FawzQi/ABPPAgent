import { describe, it, expect } from 'vitest'
import { TargetQueue } from '../../src/main/services/web-chat/target-queue'

describe('TargetQueue', () => {
  it('runs jobs for the same target in FIFO order without overlap', async () => {
    const queue = new TargetQueue()
    const order: string[] = []
    let active = 0
    let maxActive = 0

    const job = (name: string, delay: number) => async () => {
      active++
      maxActive = Math.max(maxActive, active)
      order.push(`${name}-start`)
      await new Promise((resolve) => setTimeout(resolve, delay))
      order.push(`${name}-end`)
      active--
      return name
    }

    await Promise.all([
      queue.run('deepseek', job('a', 15)),
      queue.run('deepseek', job('b', 5)),
      queue.run('deepseek', job('c', 5)),
    ])

    expect(maxActive).toBe(1)
    expect(order).toEqual(['a-start', 'a-end', 'b-start', 'b-end', 'c-start', 'c-end'])
  })

  it('runs different targets concurrently', async () => {
    const queue = new TargetQueue()
    let active = 0
    let maxActive = 0
    const job = async () => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 20))
      active--
    }

    await Promise.all([queue.run('deepseek', job), queue.run('qwen', job)])
    expect(maxActive).toBe(2)
  })

  it('does not run a queued job whose signal was aborted', async () => {
    const queue = new TargetQueue()
    const controller = new AbortController()
    let ran = false

    const first = queue.run('glm', async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    const second = queue.run(
      'glm',
      async () => {
        ran = true
      },
      controller.signal,
    )

    controller.abort()
    await first
    await expect(second).rejects.toThrow()
    expect(ran).toBe(false)
  })

  it('clears the queue slot after a running job finishes', async () => {
    const queue = new TargetQueue()
    const controller = new AbortController()
    const running = queue.run(
      'qwen',
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 30))
      },
      controller.signal,
    )
    await new Promise((resolve) => setTimeout(resolve, 5))
    controller.abort()
    await running

    const result = await queue.run('qwen', async () => 'after')
    expect(result).toBe('after')
    expect(queue.isBusy('qwen')).toBe(false)
  })
})
