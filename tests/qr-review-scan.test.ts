import { expect, test } from "bun:test";

import { codeLifetime, replaceEarly } from "../src/qr-code.ts";
import { qrPaths } from "../src/qr-routes.ts";
import { tokenFor } from "./fake-qr.ts";
import { waitFor } from "./harness.ts";
import { qrHarness } from "./qr-harness.ts";

test("the old topic can win after replacement and posts a single artifact", async () => {
  const fake = await qrHarness({ act: () => "wait" });
  try {
    const run = fake.qr(["--wait", "6"], ({ event }) => {
      if (event === "code_ready") {
        fake.advance(codeLifetime - replaceEarly);
      } else if (event === "code_replaced") {
        fake.advance(replaceEarly + 29_000);
        setTimeout(() => {
          fake.confirm(1);
        }, 12);
      }
    });
    try {
      await waitFor(() => fake.subscriptions.length === 2);
      const timer = setTimeout(() => {
        fake.advance(6 * 60_000);
      }, 200);
      const result = await run;
      clearTimeout(timer);
      expect(result.code).toBe(0);
      expect(result.events.map(({ event }) => event)).toEqual([
        "code_ready",
        "code_replaced",
        "confirmed",
        "signed_in",
      ]);
      expect(
        fake.calls.filter(({ path }) => path === qrPaths.samlArtifact)
      ).toHaveLength(1);
    } finally {
      fake.advance(6 * 60_000);
      await run;
    }
  } finally {
    await fake.clean();
  }
});

test("non-confirmation status payloads are ignored until the confirmation", async () => {
  const fake = await qrHarness({
    statuses: [
      "sample-non-json",
      '{"status":"SCANNED"}',
      '{"status":"REJECTED"}',
      '{"action":"/login/example"}',
    ],
  });
  try {
    const result = await fake.qr();
    expect(result.code).toBe(0);
    expect(result.events.map(({ event }) => event)).toEqual([
      "code_ready",
      "confirmed",
      "signed_in",
    ]);
    expect(result.stderr).not.toContain("sample-non-json");
  } finally {
    await fake.clean();
  }
});

test("publishes after subscribing and uses the raw token in the deep link", async () => {
  const fake = await qrHarness({ act: () => "wait" });
  try {
    let callsBeforePicture = 0;
    const run = fake.qr([], ({ event }) => {
      if (event === "code_ready") {
        callsBeforePicture = fake.calls.filter(({ path }) =>
          path.endsWith("/websocket")
        ).length;
        setTimeout(() => {
          fake.confirm(1);
        }, 12);
      }
    });
    const result = await run;
    expect(result.code).toBe(0);
    expect(callsBeforePicture).toBe(1);
    expect(result.events[0].deepLink).toBe(
      `mobywatel://app/institutions?qrCode=${tokenFor(1)}`
    );
  } finally {
    await fake.clean();
  }
});

test("five failed channel connections leave the picture unpublished", async () => {
  const fake = await qrHarness({ upgradeDenied: true });
  try {
    const result = await fake.qr(["--wait", "0.12"]);
    expect(result.events.map(({ event }) => event)).toEqual(["failed"]);
    expect(result.events[0]).toMatchObject({
      code: "STATUS_CHANNEL_UNAVAILABLE",
      step: "channel",
    });
    expect(
      fake.calls.filter(({ path }) => path.endsWith("/websocket"))
    ).toHaveLength(5);
    expect(fake.calls.filter(({ path }) => path === qrPaths.info)).toHaveLength(
      4
    );
  } finally {
    await fake.clean();
  }
});

test("limits the scan deadline to 25 minutes", async () => {
  const fake = await qrHarness();
  try {
    const refused = await fake.qr(["--wait", "25.1"]);
    expect(refused.code).toBe(1);
    expect(refused.events[0]).toMatchObject({ code: "USAGE" });
    expect(fake.calls).toEqual([]);
    const accepted = await fake.qr(["--wait", "25"]);
    expect(accepted.code).toBe(0);
  } finally {
    await fake.clean();
  }
});
