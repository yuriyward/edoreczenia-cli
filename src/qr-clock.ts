export interface QrClock {
  now: () => number;
  deadline: (at: number) => AbortSignal;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

export const qrClock: QrClock = {
  deadline: (at) => {
    const remaining = at - Date.now();
    return remaining <= 0
      ? AbortSignal.abort()
      : AbortSignal.timeout(remaining);
  },
  now: Date.now,
  sleep: async (ms, signal) => {
    signal.throwIfAborted();
    const done = Promise.withResolvers<undefined>();
    const timer = setTimeout(done.resolve, ms);
    const abort = () => {
      done.reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      await done.promise;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  },
};
