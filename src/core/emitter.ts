/**
 * Minimal typed event emitter. A throwing listener is logged and isolated so it cannot
 * break other subscribers or the caller of emit().
 */
export class Emitter<E extends object> {
  private readonly listeners = new Map<keyof E, Set<(payload: never) => void>>();

  /** Subscribes; returns an unsubscribe function. */
  on<K extends keyof E>(event: K, cb: (payload: E[K]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(cb);
    return () => {
      this.listeners.get(event)?.delete(cb);
    };
  }

  /** Synchronously notifies all subscribers of `event`. */
  emit<K extends keyof E>(event: K, payload: E[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const cb of [...set]) {
      try {
        (cb as (payload: E[K]) => void)(payload);
      } catch (err) {
        console.error(`[core] listener for "${String(event)}" failed`, err);
      }
    }
  }
}
