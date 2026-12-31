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

export const returnBudget = (clock: QrClock, stop: AbortSignal) => {
  let end = clock.now() + 120_000;
  return {
    expired: () => clock.now() >= end,
    async readChoice(read: (signal: AbortSignal) => Promise<string | null>) {
      const remaining = end - clock.now();
      if (remaining <= 0) {
        clock.deadline(end).throwIfAborted();
      }
      try {
        return await read(
          AbortSignal.any([stop, clock.deadline(clock.now() + 5 * 60_000)])
        );
      } finally {
        end = clock.now() + remaining;
      }
    },
    signal: () => AbortSignal.any([stop, clock.deadline(end)]),
  };
};
