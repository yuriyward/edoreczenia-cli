import { expect, test } from "bun:test";

import { qrPaths } from "../src/qr-routes.ts";
import { SessionStore } from "../src/session-store.ts";
import { failure, waitFor } from "./harness.ts";
import { qrHarness } from "./qr-harness.ts";

test("cookie import stops at government sign-in without calling the QR routes", async () => {
  const fake = await qrHarness();
  try {
    fake.setup.cookieRefused = true;
    failure(await fake.signIn(), "COOKIES_REFUSED");
    expect(fake.calls.map(({ path }) => path)).toEqual([qrPaths.authorize]);
  } finally {
    await fake.clean();
  }
});

test("a concurrent logout prevents a waiting QR sign-in from replacing the session", async () => {
  const pending = Promise.withResolvers<undefined>();
  const fake = await qrHarness({ artifactHold: pending.promise });
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    const store = new SessionStore(fake.state);
    const before = store.status();
    const login = fake.qr();
    try {
      await waitFor(() =>
        fake.calls.some(({ path }) => path === qrPaths.samlArtifact)
      );
      expect(store.status()).toEqual(before);
      const logout = await fake.cli(["auth", "logout"]);
      expect(logout.code).toBe(0);
      pending.resolve();
      const completed = await login;
      expect(completed.code).toBe(1);
      expect(completed.events.at(-1)).toMatchObject({
        code: "SESSION_CHANGED",
        event: "failed",
      });
      expect(store.status()).toEqual({
        ended: "logout",
        generation: before.generation + 1,
        session: null,
      });
    } finally {
      pending.resolve();
      await login;
    }
  } finally {
    await fake.clean();
  }
});

test("QR publication leaves a preexisting file untouched", async () => {
  const fake = await qrHarness();
  const data = "sample-existing-file";
  try {
    await Bun.write(fake.png, data);
    const result = await fake.qr();
    expect(result.code).toBe(1);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      code: "QR_FILE_ERROR",
      event: "failed",
    });
    const existing = await Bun.file(fake.png).text();
    expect(existing).toBe(data);
  } finally {
    await fake.clean();
  }
});
test.each(["text", "password"] as const)(
  "never submits a form containing a visible %s input",
  async (type) => {
    const fake = await qrHarness({ formAtStart: type });
    try {
      const result = await fake.qr();
      expect(result.code).toBe(1);
      expect(result.events.at(-1)).toMatchObject({
        code: "REQUEST_NOT_ALLOWED",
        event: "failed",
      });
      expect(fake.calls.some(({ path }) => path === qrPaths.samlRequest)).toBe(
        false
      );
    } finally {
      await fake.clean();
    }
  }
);

test.each(["expired", "refused"] as const)(
  "a session ending as %s during the scan can be replaced",
  async (ended) => {
    const pending = Promise.withResolvers<undefined>();
    const fake = await qrHarness({ artifactHold: pending.promise });
    try {
      const imported = await fake.signIn();
      expect(imported.code).toBe(0);
      const store = new SessionStore(fake.state);
      const before = store.status();
      const login = fake.qr();
      try {
        await waitFor(() =>
          fake.calls.some(({ path }) => path === qrPaths.samlArtifact)
        );
        await store.change(() => ({
          ended,
          newGeneration: true,
          replacement: null,
          result: null,
        }));
        pending.resolve();
        const result = await login;
        expect(result.code).toBe(0);
        expect(store.status().generation).toBe(before.generation + 2);
        expect(store.status().ended).toBeNull();
      } finally {
        pending.resolve();
        await login;
      }
    } finally {
      await fake.clean();
    }
  }
);

test.each(["logout", "newer"] as const)(
  "a %s still wins if a saved session also ends during the scan",
  async (kind) => {
    const pending = Promise.withResolvers<undefined>();
    const fake = await qrHarness({ artifactHold: pending.promise });
    try {
      const first = await fake.signIn();
      expect(first.code).toBe(0);
      const store = new SessionStore(fake.state);
      const login = fake.qr();
      try {
        await waitFor(() =>
          fake.calls.some(({ path }) => path === qrPaths.samlArtifact)
        );
        if (kind === "newer") {
          const second = await fake.signIn();
          expect(second.code).toBe(0);
        }
        await store.change(() => ({
          ended: "expired",
          newGeneration: true,
          replacement: null,
          result: null,
        }));
        if (kind === "logout") {
          const logout = await fake.cli(["auth", "logout"]);
          expect(logout.code).toBe(0);
        }
        pending.resolve();
        const result = await login;
        expect(result.events.at(-1)).toMatchObject({
          code: "SESSION_CHANGED",
          step: "session",
        });
        expect(store.status().session).toBeNull();
      } finally {
        pending.resolve();
        await login;
      }
    } finally {
      await fake.clean();
    }
  }
);
