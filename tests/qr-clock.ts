import type { QrClock } from "../src/qr-clock.ts";

export const controlClock = () => {
  let now = Date.now();
  const deadlines = new Map<number, AbortController>();

  const advance = (ms: number) => {
    now += ms;
    for (const [at, controller] of deadlines) {
      if (at <= now) {
        deadlines.delete(at);
        controller.abort();
      }
    }
  };

  const clock: QrClock = {
    deadline: (at) => {
      if (at <= now) {
        return AbortSignal.abort();
      }
      const existing = deadlines.get(at);
      if (existing) {
        return existing.signal;
      }
      const controller = new AbortController();
      deadlines.set(at, controller);
      return controller.signal;
    },
    now: () => now,
    sleep: async (ms, signal) => {
      signal.throwIfAborted();
      advance(ms);
      await Promise.resolve();
    },
  };
  return { advance, clock };
};
