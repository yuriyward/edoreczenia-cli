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

test("five failures on the old channel leave the newest code scannable", async () => {
  let dropOld = false;
  const fake = await qrHarness({
    act: (code) => (code === 1 && dropOld ? "drop" : "wait"),
  });
  try {
    const run = fake.qr(["--wait", "6"], ({ event }) => {
      if (event === "code_ready") {
        fake.advance(codeLifetime - replaceEarly);
      }
    });
    try {
      await waitFor(() => fake.subscriptions.includes(2));
      dropOld = true;
      fake.disconnect(1);
      await waitFor(
        () => fake.subscriptions.filter((code) => code === 1).length === 5
      );
      await Bun.sleep(25);
      fake.confirm(2);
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

test("timeout and debug report only bounded, masked keys from ignored messages", async () => {
  const keys = Array.from(
    { length: 24 },
    (_, index) => `sample-${String.fromCodePoint(97 + index)}`
  );
  const example = {
    status12: "sample-secret-value",
    ["long".repeat(12)]: "sample-secret-value",
    ...Object.fromEntries(keys.map((key) => [key, "sample-secret-value"])),
  };
  const fake = await qrHarness({
    act: () => "wait",
    statuses: [
      JSON.stringify(example),
      "sample-non-json",
      '{"status12":"sample-secret-value"}',
    ],
  });
  try {
    const run = fake.qr(["--wait", "1"]);
    try {
      await waitFor(() => fake.waiting() === 1);
      await Bun.sleep(15);
    } finally {
      fake.advance(60_000);
    }
    const result = await run;
    expect(result.events.at(-1)).toMatchObject({
      code: "SIGN_IN_TIMEOUT",
      step: "channel",
    });
    const reason = String(result.events.at(-1)?.reason);
    const summary =
      /Ignored 3 status message\(s\); keys \[(?<keys>[^\]]*)\]\./u.exec(reason);
    expect(summary).not.toBeNull();
    const savedKeys = summary?.groups?.keys.split(", ") ?? [];
    expect(savedKeys).toHaveLength(20);
    expect(savedKeys).toContain("status#");
    expect(savedKeys).toContain("long".repeat(10));
    expect(savedKeys.every((key) => key.length <= 40)).toBe(true);
    expect(result.stderr).toContain(summary?.[0] ?? "missing summary");
    for (const secret of [
      "sample-secret-value",
      "sample-non-json",
      "status12",
    ]) {
      expect(reason).not.toContain(secret);
      expect(result.stderr).not.toContain(secret);
    }
  } finally {
    await fake.clean();
  }
});

test.each(["SAMLart", "SaMlArT"])(
  "confirms with the artifact field %s",
  async (artifactKey) => {
    const fake = await qrHarness({ artifactKey });
    try {
      const run = fake.qr(["--wait", "1"]);
      try {
        await waitFor(() => fake.subscriptions.length === 1);
        await Bun.sleep(15);
      } finally {
        fake.advance(60_000);
      }
      const result = await run;
      expect(result.code).toBe(0);
      expect(result.events.map(({ event }) => event)).toEqual([
        "code_ready",
        "confirmed",
        "signed_in",
      ]);
    } finally {
      await fake.clean();
    }
  }
);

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
