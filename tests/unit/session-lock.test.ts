import { describe, it, expect } from 'vitest'
import { KeyedLock } from '../../src/main/services/agent/session-lock'

describe('KeyedLock', () => {
  it('serializes acquire callers for the same key', async () => {
    const lock = new KeyedLock()
    const order: string[] = []

    const first = (async () => {
      const release = await lock.acquire('a')
      order.push('first-start')
      await new Promise((resolve) => setTimeout(resolve, 20))
      order.push('first-end')
      release()
    })()

    const second = (async () => {
      const release = await lock.acquire('a')
      order.push('second-start')
      order.push('second-end')
      release()
    })()

    await Promise.all([first, second])
    expect(order).toEqual(['first-start', 'first-end', 'second-start', 'second-end'])
  })

  it('tryAcquire rejects while held and works again after release', () => {
    const lock = new KeyedLock()
    const release = lock.tryAcquire('s1')
    expect(release).not.toBeNull()
    expect(lock.isHeld('s1')).toBe(true)
    expect(lock.tryAcquire('s1')).toBeNull()

    release!()
    expect(lock.isHeld('s1')).toBe(false)
    const again = lock.tryAcquire('s1')
    expect(again).not.toBeNull()
    again!()
  })

  it('releases the lock when the guarded block throws', async () => {
    const lock = new KeyedLock()
    await expect(
      (async () => {
        const release = await lock.acquire('throw')
        try {
          throw new Error('boom')
        } finally {
          release()
        }
      })(),
    ).rejects.toThrow('boom')
    expect(lock.isHeld('throw')).toBe(false)
  })
})
