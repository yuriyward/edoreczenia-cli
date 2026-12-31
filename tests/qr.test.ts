import { expect, test } from "bun:test";
import { lstatSync, readFileSync } from "node:fs";

import { record, signInOrigins } from "../src/protocol.ts";
import { codeLifetime, replaceEarly } from "../src/qr-code.ts";
import { qrPaths } from "../src/qr-routes.ts";
import { SessionStore } from "../src/session-store.ts";
import {
  mobileCookie,
  pictureData,
  privatePage,
  sampleArtifact,
  tokenFor,
} from "./fake-qr.ts";
import { publicDebug, waitFor } from "./harness.ts";
import { controlClock } from "./qr-clock.ts";
import { qrHarness } from "./qr-harness.ts";
import type { QrRun } from "./qr-harness.ts";

const events = (result: QrRun) => result.events.map(({ event }) => event);

const safeDiagnostics = (result: QrRun): void => {
  const text =
    result.stderr +
    JSON.stringify(
      result.events.filter(
        ({ event }) => event !== "code_ready" && event !== "code_replaced"
      )
    );
  publicDebug(text);
  for (const secret of [
    tokenFor(1),
    "sample-qr-secret",
    pictureData,
    "mobywatel://",
    sampleArtifact,
    mobileCookie,
    privatePage,
  ]) {
    expect(text).not.toContain(secret);
  }
  expect(result.events.every(({ schemaVersion }) => schemaVersion === 1)).toBe(
    true
  );
};

const failed = (result: QrRun, code: string): void => {
  expect(result.code).toBe(1);
  expect(result.events.at(-1)).toMatchObject({
    code,
    event: "failed",
  });
  expect(result.events.at(-1)?.next).toBeString();
  expect(String(result.events.at(-1)?.next)).toContain(
    "bun run src/cli.ts auth "
  );
  safeDiagnostics(result);
};

test("QR sign-in publishes a private picture and saves the same status as import", async () => {
  const fake = await qrHarness();
  try {
    let pictureMode = 0;
    let picture = "";
    const result = await fake.qr([], ({ event }) => {
      if (event === "code_ready") {
        // oxlint-disable-next-line no-bitwise -- Assert Unix file permissions.
        pictureMode = lstatSync(fake.png).mode & 0o777;
        picture = readFileSync(fake.png).toString("base64");
      }
    });
    expect(result.code).toBe(0);
    expect(events(result)).toEqual(["code_ready", "confirmed", "signed_in"]);
    expect(pictureMode).toBe(0o600);
    expect(`data:image/png;base64,${picture}`).toBe(pictureData);
    const link = String(result.events[0].deepLink);
    expect(result.events[0]).toMatchObject({
      codeNumber: 1,

      expiresAt: new Date(fake.clock.now() + codeLifetime).toISOString(),
      path: fake.png,
    });
    expect(link).toStartWith("mobywatel://app/institutions?qrCode=");
    expect(new URL(link).searchParams.get("qrCode")).toBe(tokenFor(1));
    expect(await Bun.file(fake.png).exists()).toBe(false);
    const status = await fake.cli(["auth", "status"]);
    expect(result.events.at(-1)?.data).toEqual(status.events[0].data);
    const saved = new SessionStore(fake.state).status();
    expect(saved.session?.cookies.map(({ name }) => name)).toEqual([
      "KEYCLOAK_IDENTITY",
    ]);
    expect(saved.generation).toBe(1);
    const mobilePaths = fake.calls
      .filter(({ cookie }) => cookie.includes(mobileCookie))
      .map(({ path }) => path);
    expect(mobilePaths.slice(0, 3)).toEqual([
      "/",
      qrPaths.picture,
      qrPaths.info,
    ]);
    expect(mobilePaths[3]).toMatch(/^\/statuswebsocket\//u);
    expect(
      fake.calls.find(({ path }) => path === qrPaths.samlArtifact)?.origin
    ).toBe(signInOrigins.mobile);
    safeDiagnostics(result);
  } finally {
    await fake.clean();
  }
});

test("replaces a near-expired code by rename, then confirms code two", async () => {
  const control = controlClock();
  const fake = await qrHarness(
    {
      act: (issue) => {
        if (issue === 1) {
          control.advance(codeLifetime - replaceEarly);
          return "wait";
        }
        return "confirm";
      },
    },
    control
  );
  try {
    const inodes: number[] = [];
    const result = await fake.qr([], ({ event }) => {
      if (event === "code_ready" || event === "code_replaced") {
        inodes.push(lstatSync(fake.png).ino);
      }
    });
    expect(result.code).toBe(0);
    expect(events(result)).toEqual([
      "code_ready",
      "code_replaced",
      "confirmed",
      "signed_in",
    ]);
    expect(result.events[1]).toMatchObject({ codeNumber: 2, path: fake.png });
    expect(inodes).toHaveLength(2);
    expect(inodes[0]).not.toBe(inodes[1]);
    expect(fake.subscriptions).toEqual([1, 2]);
    expect(await Bun.file(fake.png).exists()).toBe(false);
    safeDiagnostics(result);
  } finally {
    await fake.clean();
  }
});

test("reconnects a dropped status channel on the same QR topic", async () => {
  const fake = await qrHarness({
    act: (_issue, connection) => (connection === 1 ? "drop" : "confirm"),
  });
  try {
    const result = await fake.qr();
    expect(result.code).toBe(0);
    expect(events(result)).toEqual(["code_ready", "confirmed", "signed_in"]);
    expect(fake.subscriptions).toEqual([1, 1]);
    expect(fake.calls.filter(({ path }) => path === qrPaths.info)).toHaveLength(
      2
    );
  } finally {
    await fake.clean();
  }
});

test("times out with a final failed event and removes the picture", async () => {
  const fake = await qrHarness({ act: () => "wait" });
  try {
    const result = await fake.qr(["--wait", "1"], ({ event }) => {
      if (event === "code_ready") {
        fake.advance(60_000);
      }
    });
    failed(result, "SIGN_IN_TIMEOUT");
    expect(events(result)).toEqual(["code_ready", "failed"]);
    expect(await Bun.file(fake.png).exists()).toBe(false);
    expect(new SessionStore(fake.state).status().session).toBeNull();
  } finally {
    await fake.clean();
  }
});

test.each(["radio", "select", "buttons"] as const)(
  "chooses one explicit personal label from %s",
  async (type) => {
    const fake = await qrHarness({
      choice: { labels: ["Example company", "Osoba fizyczna"], type },
    });
    try {
      const result = await fake.qr();
      expect(result.code).toBe(0);
      expect(events(result)).toEqual(["code_ready", "confirmed", "signed_in"]);
      expect(fake.choices).toEqual(["selection-1-1"]);
    } finally {
      await fake.clean();
    }
  }
);

test("ambiguous options get stable ids across new values and a reordered form", async () => {
  const page = {
    labels: ["Example A", "Example B"],
    reverse: false,
    type: "radio" as const,
  };
  const fake = await qrHarness({ choice: page });
  try {
    const unclear = await fake.qr();
    failed(unclear, "CHOICE_NEEDED");
    expect(events(unclear)).toEqual([
      "code_ready",
      "confirmed",
      "choice_needed",
      "failed",
    ]);
    const offered = unclear.events[2].options;
    expect(Array.isArray(offered)).toBe(true);
    const [option] = Array.isArray(offered) ? offered.map(record) : [];
    expect(option?.label).toBe("Example A");
    expect(fake.choices).toEqual([]);
    page.reverse = true;
    const answered = await fake.qr(["--choose", String(option?.id)]);
    expect(answered.code).toBe(0);
    expect(fake.choices).toEqual(["selection-2-0"]);
  } finally {
    await fake.clean();
  }
});

test.each(["refuse", "error", "foreign", "foreignPath"] as const)(
  "safely stops on %s and preserves the saved session",
  async (kind) => {
    const plan: Parameters<typeof qrHarness>[0] = {
      act: () => (kind === "refuse" ? "refuse" : "confirm"),
      portalError: kind === "error",
    };
    if (kind === "foreign") {
      plan.action = `https://example.invalid/${sampleArtifact}`;
    }
    if (kind === "foreignPath") {
      plan.action = `${signInOrigins.government}/unauthorized/${sampleArtifact}`;
    }
    const fake = await qrHarness(plan);
    try {
      const imported = await fake.signIn();
      expect(imported.code).toBe(0);
      const store = new SessionStore(fake.state);
      const before = store.status();
      const result = await fake.qr();
      const expected = {
        error: "SIGN_IN_RESPONSE",
        foreign: "REQUEST_NOT_ALLOWED",
        foreignPath: "REQUEST_NOT_ALLOWED",
        refuse: "SIGN_IN_REFUSED",
      };
      failed(result, expected[kind]);
      expect(store.status()).toEqual(before);
      expect(await Bun.file(fake.png).exists()).toBe(false);
      expect(
        fake.calls.filter(({ path }) => path === qrPaths.samlArtifact)
      ).toHaveLength(kind === "error" ? 1 : 0);
    } finally {
      await fake.clean();
    }
  }
);

test("Ctrl-C leaves the old session and removes the picture in a noninteractive process", async () => {
  const fake = await qrHarness({ act: () => "wait" });
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    const store = new SessionStore(fake.state);
    const before = store.status();
    const { output, proc } = fake.spawn([
      "--debug",
      "auth",
      "login",
      "--qr",
      fake.png,
    ]);
    try {
      await waitFor(() => fake.waiting() === 1);
      expect(await Bun.file(fake.png).exists()).toBe(true);
      proc.kill("SIGINT");
      const result = await output;
      failed(result, "SIGN_IN_STOPPED");
      expect(events(result)).toEqual(["code_ready", "failed"]);
      expect(store.status()).toEqual(before);
      expect(await Bun.file(fake.png).exists()).toBe(false);
    } finally {
      if (proc.exitCode === null) {
        proc.kill("SIGKILL");
      }
      await output;
    }
  } finally {
    await fake.clean();
  }
});
