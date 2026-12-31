import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";

import { SessionStore } from "../src/session-store.ts";
import { data, fileCalls, items } from "./archive-assert.ts";
import { isUnopenedContent, scenario } from "./fake-portal.ts";
import { start, waitFor } from "./harness.ts";
import { fakeFolders } from "./mailbox-fixture.ts";
import { letter, sample } from "./sample.ts";

const stages = ["before_file", "after_file", "between_letters"];

test.each(stages)("sync recovers after death at %s", async (stage) => {
  const fake = await start();
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    const marker = path.join(fake.directory, "checkpoint");
    const interrupted = fake.spawn(["sync"], undefined, {
      ...process.env,
      EDOR_TEST_MARKER: marker,
      EDOR_TEST_STAGE: stage,
    });
    try {
      await waitFor(() => existsSync(marker));
      interrupted.proc.kill("SIGKILL");
      const killed = await interrupted.output;
      expect(killed.code).not.toBe(0);
    } finally {
      if (interrupted.proc.exitCode === null) {
        interrupted.proc.kill("SIGKILL");
        await interrupted.output;
      }
    }
    const report = data(await fake.cli(["sync"]));
    expect(report.complete).toBe(true);
    expect(fake.calls.some(isUnopenedContent)).toBe(false);
    const changes = data(await fake.cli(["changes", "--after", "0"]));
    const events = items(changes.changes);
    expect(events.map((event) => event.type)).toEqual(["baseline"]);
    expect(items(events[0].unopened).map((entry) => entry.id)).toEqual([
      sample.closed,
    ]);
    expect(
      data(await fake.cli(["letters", "get", sample.opened])).textBody
    ).toBe(sample.text);
    const before = fileCalls(fake.calls).length;
    const second = data(await fake.cli(["sync"]));
    expect(second.complete).toBe(true);
    expect(second.changes).toEqual([]);
    expect(fileCalls(fake.calls)).toHaveLength(before);
  } finally {
    await fake.clean();
  }
});

test("sync preserves vanished letters and records a late proof on an old sent letter", async () => {
  const setup = scenario();
  const folders = fakeFolders(setup);
  folders.SENT[0].messageMetadata.submissionDate = "2024-01-01T10:00:00Z";
  const evidence = {
    [sample.sent]: [
      {
        evidenceId: "sample-sending-proof",
        messageId: sample.sent,
        type: "A.1",
      },
    ],
  };
  setup.mailbox = { evidence, folders };
  const fake = await start(setup);
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    const first = data(await fake.cli(["sync"]));
    expect(first.complete).toBe(true);
    const previous = fileCalls(fake.calls).length;
    folders.INBOX = folders.INBOX.filter(
      (item) => item.messageMetadata.messageId !== sample.opened
    );
    evidence[sample.sent].push({
      evidenceId: "sample-late-proof",
      messageId: sample.sent,
      type: "D.1",
    });
    const report = data(await fake.cli(["sync"]));
    expect(report.complete).toBe(true);
    expect(items(report.changes)).toMatchObject([
      { id: sample.sent, proofId: "sample-late-proof", type: "new_proof" },
    ]);
    expect(fileCalls(fake.calls)).toHaveLength(previous + 1);
    expect(
      data(await fake.cli(["letters", "get", sample.opened])).textBody
    ).toBe(sample.text);
    const after = items(report.changes)[0].seq;
    expect(
      data(await fake.cli(["changes", "--after", String(after)])).changes
    ).toEqual([]);
    expect(data(await fake.cli(["sync"])).changes).toEqual([]);
    expect(fileCalls(fake.calls)).toHaveLength(previous + 1);
  } finally {
    await fake.clean();
  }
});

test("sync rescans a shifting paginated inbox and visits custom folders and trash", async () => {
  const setup = scenario();
  const folders = {
    ARCHIVE_SAMPLE: [letter("sample-custom")],
    DRAFTS: [letter("sample-draft")],
    INBOX: Array.from({ length: 101 }, (_, index) => {
      const item = letter(`sample-inbox-${index}`);
      item.messageControlData.opened = false;
      return item;
    }),
    SENT: [],
    TRASH: [letter("sample-trash")],
  };
  setup.mailbox = { folders, offsetShift: true };
  const fake = await start(setup);
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    const report = data(await fake.cli(["sync"]));
    expect(report.complete).toBe(true);
    expect(items(report.folders).map((folder) => folder.label)).toEqual([
      "ARCHIVE_SAMPLE",
      "INBOX",
      "SENT",
      "TRASH",
    ]);
    expect(
      fake.calls.filter(
        (call) => call.label === "INBOX" && call.offset === "100"
      ).length
    ).toBeGreaterThanOrEqual(3);
    expect(fake.calls.some((call) => call.label === "DRAFTS")).toBe(false);
    expect(items(report.unopened)).toHaveLength(101);
  } finally {
    await fake.clean();
  }
});

test("ambiguous folder counts retain received and sent data without a complete baseline", async () => {
  const fake = await start({
    ...scenario(),
    mailbox: { unknownFolders: true },
  });
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    const report = data(await fake.cli(["sync"]));
    expect(report).toMatchObject({
      complete: false,
      folders: "unknown",
      lastComplete: null,
    });
    expect(data(await fake.cli(["letters", "list"])).total).toBe(2);
    expect(
      data(await fake.cli(["letters", "list", "--folder", "sent"])).total
    ).toBe(1);
    expect(
      fake.calls.some(
        (call) =>
          call.format === "full" && call.path.endsWith(`/${sample.sent}`)
      )
    ).toBe(true);
    expect(data(await fake.cli(["changes"])).changes).toEqual([]);
  } finally {
    await fake.clean();
  }
});

test("both export formats report unopened content and failed parts while offline", async () => {
  const fake = await start({ ...scenario(), fileFault: "wrong_hash" });
  try {
    expect(data(await fake.cli(["letters", "list"])).total).toBe(0);
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    expect(data(await fake.cli(["sync"])).complete).toBe(true);
    const store = new SessionStore(fake.state);
    await store.change(async ({ session }) => {
      if (!session) {
        throw new Error("Expected an imported session.");
      }
      return await Promise.resolve({
        replacement: { ...session, endsAt: Date.now() - 1 },
        result: null,
      });
    });
    await fake.server.stop(true);
    const local = data(await fake.cli(["letters", "get", sample.opened]));
    expect(local.textBody).toBe(sample.text);
    expect(
      data(await fake.cli(["letters", "search", sample.text])).letters
    ).toBeInstanceOf(Array);
    const output = path.join(fake.directory, "export-json");
    const exported = data(
      await fake.cli(["letters", "export", "--format", "json", "--to", output])
    );
    expect(exported.complete).toBe(false);
    const missing = items(exported.missing);
    expect(missing.find((part) => part.id === sample.closed)).toMatchObject({
      content: true,
    });
    const broken = missing.find((part) => part.id === sample.opened);
    expect(items(broken?.parts)[0]).toMatchObject({ status: "failed" });
    expect(await Bun.file(path.join(output, "mailbox.json")).text()).toContain(
      sample.closed
    );
    const markdown = path.join(fake.directory, "export-markdown");
    expect(
      data(await fake.cli(["letters", "export", "--to", markdown])).complete
    ).toBe(false);
    await store.change(
      async () => await Promise.resolve({ replacement: null, result: null })
    );
    expect(data(await fake.cli(["letters", "list"])).total).toBe(2);
    const index = await Bun.file(path.join(markdown, "index.md")).text();
    expect(index).toContain("/letter.md)");
    expect(index).toContain("letter content");
    expect(index).toContain("(failed)");
  } finally {
    await fake.clean();
  }
});
