import type { WebChatTargetId } from "@shared/types";

type Job<T> = () => Promise<T>;

/**
 * FIFO queue per web-chat target.
 *
 * A single provider page (BrowserWindow) is shared state: two sessions sending
 * prompts to the same provider simultaneously would interleave prompts and
 * scrape each other's responses. Every prompt delivery must run inside this
 * queue so only one conversation turn touches a target at a time.
 */
export class TargetQueue {
  private tails = new Map<WebChatTargetId, Promise<unknown>>();
  private counts = new Map<WebChatTargetId, number>();

  isBusy(targetId: WebChatTargetId): boolean {
    return (this.counts.get(targetId) ?? 0) > 0;
  }

  async run<T>(
    targetId: WebChatTargetId,
    job: Job<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const previous = this.tails.get(targetId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.tails.set(targetId, tail);

    await previous;

    const cleanup = () => {
      release();
      if (this.tails.get(targetId) === tail) this.tails.delete(targetId);
    };

    if (signal?.aborted) {
      cleanup();
      throw new DOMException("Aborted", "AbortError");
    }

    this.counts.set(targetId, (this.counts.get(targetId) ?? 0) + 1);
    try {
      return await job();
    } finally {
      const left = (this.counts.get(targetId) ?? 1) - 1;
      if (left <= 0) this.counts.delete(targetId);
      else this.counts.set(targetId, left);
      cleanup();
    }
  }
}

let singleton: TargetQueue | null = null;

export function getTargetQueue(): TargetQueue {
  if (!singleton) singleton = new TargetQueue();
  return singleton;
}

/** @internal test helper */
export function _resetTargetQueueForTest(): void {
  singleton = null;
}
