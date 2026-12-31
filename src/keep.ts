import { command } from "./errors.ts";
import { processLock } from "./process-lock.ts";
import { renewalDueAt } from "./session.ts";
import type { Sessions } from "./session.ts";

const keepCommand = `${command} auth keep`;

interface Clock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const realtime: Clock = { now: Date.now, sleep: Bun.sleep };

export const keep = async (
  directory: string,
  sessions: Sessions,
  clock = realtime
) => {
  const release = processLock(directory, "keep.lock", keepCommand);
  try {
    // oxlint-disable no-await-in-loop -- Plan the next wake-up from the renewal result.
    for (;;) {
      const wake = clock.now();
      const { session } = sessions.saved();
      const result = await sessions.renewIfDue();
      if (result.kind === "ok") {
        const next = renewalDueAt(result.session);
        await clock.sleep(Math.max(0, next - clock.now()));
      } else if (result.kind === "outage") {
        const retry = Math.min(wake + 60_000, session?.endsAt ?? Infinity);
        await clock.sleep(Math.max(0, retry - clock.now()));
      } else {
        return { event: "session_ended", reason: result.kind };
      }
    }
    // oxlint-enable no-await-in-loop
  } finally {
    release();
  }
};
