import { expect, spyOn, test } from "bun:test";

import { openLetter } from "../src/open-letter.ts";
import { mailboxPath, record } from "../src/protocol.ts";
import { Portal } from "../src/transport.ts";
import { scenario } from "./fake-portal.ts";
import { failure, start } from "./harness.ts";
import { fakeFolders } from "./mailbox-fixture.ts";
import { sample } from "./sample.ts";

const open = ["letters", "open", sample.closed, "--user-confirmed"];
const fullCalls = (
  calls: { path: string; format: string | null }[],
  id = sample.closed
): number =>
  calls.filter(
    (call) =>
      call.path === `${mailboxPath}/${sample.mailbox}/messages/${id}` &&
      call.format === "full"
  ).length;

test.each(["opened", "pending", "stub"] as const)(
  "confirmed opening with %s uses one content request per invocation",
  async (first) => {
    const setup = scenario();
    setup.mailbox = { folders: fakeFolders(setup), opening: [first, "opened"] };
    const fake = await start(setup);
    try {
      const imported = await fake.signIn();
      expect(imported.code).toBe(0);
      const initial = await fake.cli(open);
      expect(initial.code).toBe(0);
      const result = record(record(JSON.parse(initial.stdout)).data);
      expect(result.result).toBe(first === "opened" ? "opened" : "preparing");
      expect(fullCalls(fake.calls)).toBe(1);
      if (first !== "opened") {
        const retried = await fake.cli(open);
        expect(retried.code).toBe(0);
        expect(retried.stdout).toContain('"result":"opened"');
        expect(retried.stdout).toContain('"result":"preparing"');
        expect(fullCalls(fake.calls)).toBe(2);
      }
      const stored = await fake.cli(["letters", "get", sample.closed]);
      expect(stored.stdout).toContain(sample.text);
    } finally {
      await fake.clean();
    }
  }
);

const openInProcess = async (fake: Awaited<ReturnType<typeof start>>) => {
  const client = new Portal(fake.bases).mailbox(
    { address: sample.mailbox, organizationId: "sample-org" },
    sample.access
  );
  return await openLetter(
    fake.state,
    sample.mailbox,
    sample.closed,
    true,
    client
  );
};

const scaleRequestTimers = () => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  return spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
    timeout(ms / 100)
  );
};

test("a confirmed opening can finish after the old ten-second deadline", async () => {
  const setup = scenario();
  setup.mailbox = {
    folders: fakeFolders(setup),
    opening: ["opened"],
    openingDelayMs: 250,
  };
  const fake = await start(setup);
  const timers = scaleRequestTimers();
  try {
    expect(await openInProcess(fake)).toMatchObject({
      result: "opened",
      saved: true,
    });
    expect(fullCalls(fake.calls)).toBe(1);
  } finally {
    timers.mockRestore();
    await fake.clean();
  }
});

test("an uncertain open is recorded without retry", async () => {
  const setup = scenario();
  setup.mailbox = { folders: fakeFolders(setup), opening: ["timeout"] };
  const fake = await start(setup);
  const timers = scaleRequestTimers();
  try {
    expect(await openInProcess(fake)).toMatchObject({
      result: "unknown",
      saved: false,
    });
    expect(fullCalls(fake.calls)).toBe(1);
  } finally {
    timers.mockRestore();
    await fake.clean();
  }
});

test("opening without consent, a missing ID or an ePUAP item issues no full request", async () => {
  const setup = scenario();
  const folders = fakeFolders(setup);
  folders.INBOX[0].messageMetadata.service = "ePUAP";
  setup.mailbox = { folders };
  const fake = await start(setup);
  try {
    failure(await fake.cli(open.slice(0, -1)), "CONFIRMATION_REQUIRED", 2);
    expect(fake.calls).toHaveLength(0);
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    failure(
      await fake.cli(["letters", "open", "sample-missing", "--user-confirmed"]),
      "LETTER_NOT_LISTED"
    );
    failure(await fake.cli(open), "LETTER_OPEN_UNSUPPORTED");
    expect(fake.calls.some((call) => call.format === "full")).toBe(false);
    const read = await fake.cli([
      "letters",
      "open",
      sample.opened,
      "--user-confirmed",
    ]);
    expect(read.stdout).toContain('"previousAttempt":null');
    expect(read.stdout).toContain('"result":"opened"');
    expect(fullCalls(fake.calls, sample.opened)).toBe(1);
  } finally {
    await fake.clean();
  }
});
