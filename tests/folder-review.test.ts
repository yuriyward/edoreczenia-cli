import { expect, test } from "bun:test";

import { data, items } from "./archive-assert.ts";
import { scenario } from "./fake-portal.ts";
import { start } from "./harness.ts";
import { fakeFolders } from "./mailbox-fixture.ts";
import { letter, sample } from "./sample.ts";

test("a stable scan is kept when the folder count no longer matches", async () => {
  const fake = await start({
    ...scenario(),
    mailbox: { totals: { INBOX: 1 } },
  });
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    const report = data(await fake.cli(["sync"]));
    expect(report.complete).toBe(false);
    expect(
      items(report.folders).find((folder) => folder.label === "INBOX")
    ).toMatchObject({
      expected: 1,
      observed: 2,
      stable: true,
    });
    expect(items(report.unopened).map((entry) => entry.id)).toEqual([
      sample.closed,
    ]);
    expect(data(await fake.cli(["letters", "list"])).total).toBe(2);
  } finally {
    await fake.clean();
  }
});

test("unknown counts still allow a sent letter that is absent from the received list", async () => {
  const fake = await start({
    ...scenario(),
    mailbox: { unknownFolders: true },
  });
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    const result = await fake.cli(["letters", "get", sample.sent, "--live"]);
    expect(data(result).textBody).toBe(sample.text);
  } finally {
    await fake.clean();
  }
});

test("portal-supplied folder labels are encoded as one query value", async () => {
  const setup = scenario();
  const custom = "Moje sprawy &format=full";
  const folders = {
    ...fakeFolders(setup),
    [custom]: [letter("sample-custom")],
  };
  setup.mailbox = { folders };
  const fake = await start(setup);
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    expect(data(await fake.cli(["sync"])).complete).toBe(true);
    expect(
      fake.calls.some(
        (call) => call.label === custom && call.format === "metadata"
      )
    ).toBe(true);
    expect(
      data(await fake.cli(["letters", "get", sample.sent, "--live"])).textBody
    ).toBe(sample.text);
  } finally {
    await fake.clean();
  }
});

test("moved letters use their sender for origin and unclear entries stay unopened", async () => {
  const moved = letter(
    "sample-moved",
    "false",
    false,
    undefined,
    sample.mailbox
  );
  moved.messageControlData.labels = [{ label: "TRASH" }];
  moved.messageControlData.opened = false;
  const ambiguous = letter("sample-no-sender", "false", false, undefined, null);
  ambiguous.messageControlData.labels = [{ label: "CUSTOM" }];
  const setup = scenario();
  setup.mailbox = {
    folders: { ...fakeFolders(setup), CUSTOM: [ambiguous], TRASH: [moved] },
  };
  const fake = await start(setup);
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    const report = data(await fake.cli(["sync"]));
    expect(items(report.unopened).map((entry) => entry.id)).toEqual([
      sample.closed,
      "sample-no-sender",
    ]);
    const sent = data(await fake.cli(["letters", "list", "--folder", "sent"]));
    expect(
      items(sent.letters).find((entry) => entry.id === "sample-moved")
    ).toMatchObject({
      folder: "sent",
      folders: ["TRASH"],
    });
    expect(
      data(await fake.cli(["letters", "get", "sample-moved", "--live"]))
        .textBody
    ).toBe(sample.text);
    const unclear = await fake.cli([
      "letters",
      "get",
      "sample-no-sender",
      "--live",
    ]);
    expect(unclear.stderr).toContain("LETTER_UNOPENED");
    expect(
      fake.calls.some(
        (call) =>
          call.format === "full" && call.path.endsWith("/sample-no-sender")
      )
    ).toBe(false);
  } finally {
    await fake.clean();
  }
});

test("local list pages signal lastPage without a sync completeness field", async () => {
  const fake = await start();
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    data(await fake.cli(["sync"]));
    const first = data(await fake.cli(["letters", "list", "--limit", "1"]));
    const last = data(
      await fake.cli([
        "letters",
        "list",
        "--limit",
        "1",
        "--cursor",
        String(first.nextCursor),
      ])
    );
    expect(first).toMatchObject({ lastPage: false, nextCursor: "received:1" });
    expect(last).toMatchObject({ lastPage: true, nextCursor: null });
    expect(first).not.toHaveProperty("complete");
  } finally {
    await fake.clean();
  }
});
