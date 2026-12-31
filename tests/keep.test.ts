import { expect, test } from "bun:test";

import { keep } from "../src/keep.ts";
import { discoveryPath } from "../src/protocol.ts";
import { SessionStore } from "../src/session-store.ts";
import { Sessions } from "../src/session.ts";
import { Portal } from "../src/transport.ts";
import { scenario } from "./fake-portal.ts";
import { failure, start, waitFor } from "./harness.ts";
import { cookies } from "./sample.ts";

const minute = 60_000;

test.each([15, 35])(
  "keep retries through a %i minute outage using a controllable clock",
  async (minutes) => {
    const fake = await start({ ...scenario(), accessSeconds: 1 });
    const originalNow = Date.now;
    const startTime = originalNow();
    let time = startTime;
    const waits: number[] = [];
    let recovered = false;
    try {
      Date.now = () => time;
      const sessions = new Sessions(
        new SessionStore(fake.state),
        new Portal(fake.bases)
      );
      await sessions.import(cookies());
      fake.setup.refreshFault = "503";
      fake.setup.cookieFault = true;
      const ended = await keep(fake.state, sessions, {
        now: () => time,
        async sleep(delay) {
          waits.push(delay);
          time += delay;
          if (time >= startTime + minutes * minute) {
            if (minutes > 30) {
              fake.setup.refreshFault = "invalid_grant";
              fake.setup.cookieRefused = true;
            } else if (fake.setup.refreshFault === undefined) {
              recovered =
                (sessions.saved().session?.lastRenewalAt ?? null) !== null;
              await sessions.logout();
            } else {
              fake.setup.refreshFault = undefined;
              fake.setup.cookieFault = false;
            }
          }
        },
      });
      expect(ended).toEqual({
        event: "session_ended",
        reason: minutes > 30 ? "refused" : "logout",
      });
      expect(waits.slice(0, minutes).every((delay) => delay === minute)).toBe(
        true
      );
      expect(fake.setup.refreshes).toBeGreaterThanOrEqual(minutes);
      expect(recovered).toBe(minutes === 15);
    } finally {
      Date.now = originalNow;
      await fake.clean();
    }
  }
);

test("keep ends at the saved ten-hour cap without starting sign-in", async () => {
  const fake = await start();
  const originalNow = Date.now;
  let time = originalNow();
  try {
    Date.now = () => time;
    const sessions = new Sessions(
      new SessionStore(fake.state),
      new Portal(fake.bases)
    );
    await sessions.import(cookies());
    const { session } = sessions.saved();
    const expiry = session?.endsAt ?? time;
    expect(expiry - (session?.signedInAt ?? 0)).toBeLessThanOrEqual(
      10 * 60 * minute
    );
    const before = fake.calls.length;
    time = expiry;
    const ended = await keep(fake.state, sessions, {
      now: () => time,
      sleep() {
        throw new Error("An expired session must end immediately.");
      },
    });
    expect(ended).toEqual({ event: "session_ended", reason: "expired" });
    expect(fake.calls).toHaveLength(before);
    expect(sessions.saved().session).toBeNull();
  } finally {
    Date.now = originalNow;
    await fake.clean();
  }
});

test("keep rejects a second process and a killed keeper releases its lock", async () => {
  const fake = await start({ ...scenario(), accessSeconds: 1 });
  const release = Promise.withResolvers<undefined>();
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    fake.setup.refreshHold = release.promise;
    const keeper = fake.spawn(["auth", "keep"]);
    try {
      await waitFor(() => fake.setup.refreshes === 1);
      failure(await fake.cli(["auth", "keep"]), "ALREADY_RUNNING");
      keeper.proc.kill("SIGKILL");
      const killed = await keeper.output;
      expect(killed.code).not.toBe(0);
    } finally {
      if (keeper.proc.exitCode === null) {
        keeper.proc.kill("SIGKILL");
        await keeper.output;
      }
    }
    fake.setup.refreshHold = undefined;
    const cleared = await fake.cli(["auth", "logout"]);
    expect(cleared.code).toBe(0);
    const replacement = await fake.cli(["auth", "keep"]);
    expect(replacement.code).toBe(0);
    expect(replacement.stdout.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(replacement.stdout)).toEqual({
      data: { event: "session_ended", reason: "logout" },
      schemaVersion: 1,
      status: "success",
    });
  } finally {
    release.resolve();
    await fake.clean();
  }
});

test("a caller waiting on an import reads the new session", async () => {
  const fake = await start({ ...scenario(), accessSeconds: 1 });
  const release = Promise.withResolvers<undefined>();
  try {
    const original = await fake.signIn();
    expect(original.code).toBe(0);
    fake.setup.discoveryHold = release.promise;
    fake.setup.accessSeconds = 300;
    const signIn = fake.signIn();
    await waitFor(
      () =>
        fake.calls.filter((call) => call.path === discoveryPath).length === 2
    );
    const waiting = fake.spawn(["letters", "list", "--live"]);
    await Bun.sleep(125);
    release.resolve();
    const [replaced, listed] = await Promise.all([signIn, waiting.output]);
    expect(replaced.code).toBe(0);
    expect(listed.code).toBe(0);
    expect(fake.setup.refreshes).toBe(0);
  } finally {
    release.resolve();
    await fake.clean();
  }
});
