/**
 * Keyed mutual-exclusion lock.
 *
 * `acquire` serialises callers (FIFO), while `tryAcquire` fails immediately when
 * the key is already held. The orchestrator uses `tryAcquire` so a second
 * message for a running session is rejected with a clear timeline message
 * instead of silently queuing a second loop.
 */
export class KeyedLock {
  private tails = new Map<string, Promise<void>>()
  private held = new Set<string>()

  isHeld(key: string): boolean {
    return this.held.has(key)
  }

  /** Non-blocking acquire. Returns a release fn, or null when already held. */
  tryAcquire(key: string): (() => void) | null {
    if (this.held.has(key)) return null
    this.held.add(key)
    let released = false
    return () => {
      if (released) return
      released = true
      this.held.delete(key)
    }
  }

  /** Blocking (FIFO) acquire. Always resolves with a release fn. */
  async acquire(key: string): Promise<() => void> {
    const previous = this.tails.get(key) ?? Promise.resolve()
    let releaseGate!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    const tail = previous.then(() => gate)
    this.tails.set(key, tail)

    await previous
    this.held.add(key)

    let released = false
    return () => {
      if (released) return
      released = true
      this.held.delete(key)
      releaseGate()
      if (this.tails.get(key) === tail) this.tails.delete(key)
    }
  }
}
