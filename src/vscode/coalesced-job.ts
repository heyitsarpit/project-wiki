/**
 * Trailing-edge coalescing for one asynchronous job per key.
 *
 * `request(key)` settles with the result of the next run for `key`. A run starts `delayMs` after
 * the most recent request for that key, so a burst of requests (one per keystroke, say) costs one
 * run, and every request that joined it receives the same result. A request that arrives while a
 * run is in flight joins the following run. A failed run rejects only the requests that joined it.
 */
export interface CoalescedJobOptions<T> {
  readonly delayMs: number;
  readonly run: (key: string) => Promise<T>;
}

interface Waiter<T> {
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
}

interface PendingRun<T> {
  timer: ReturnType<typeof setTimeout> | undefined;
  readonly waiters: Waiter<T>[];
}

export class CoalescedJob<T> {
  private readonly pending = new Map<string, PendingRun<T>>();

  constructor(private readonly options: CoalescedJobOptions<T>) {}

  request(key: string): Promise<T> {
    let entry = this.pending.get(key);
    if (entry) {
      clearTimeout(entry.timer);
    } else {
      entry = { timer: undefined, waiters: [] };
      this.pending.set(key, entry);
    }
    const scheduled = entry;
    const result = new Promise<T>((resolve, reject) => {
      scheduled.waiters.push({ resolve, reject });
    });
    scheduled.timer = setTimeout(() => this.fire(key, scheduled), this.options.delayMs);
    return result;
  }

  private fire(key: string, entry: PendingRun<T>): void {
    if (this.pending.get(key) !== entry) return;
    this.pending.delete(key);
    let run: Promise<T>;
    try {
      run = this.options.run(key);
    } catch (error) {
      run = Promise.reject(error);
    }
    run.then(
      (value) => {
        for (const waiter of entry.waiters) waiter.resolve(value);
      },
      (error: unknown) => {
        for (const waiter of entry.waiters) waiter.reject(error);
      },
    );
  }
}
