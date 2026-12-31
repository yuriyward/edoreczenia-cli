import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";

import { record, string } from "../src/protocol.ts";
import { data, fileCalls, items } from "./archive-assert.ts";
import { scenario } from "./fake-portal.ts";
import { start } from "./harness.ts";
import { fakeFolders } from "./mailbox-fixture.ts";
import { letter, sample } from "./sample.ts";

test("matching counts establish a baseline while unverified files stay cached", async () => {
  const setup = { ...scenario(), fileFault: "unverified" as const };
  const folders = fakeFolders(setup);
  setup.mailbox = { folders };
  const fake = await start(setup);
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    const first = data(await fake.cli(["sync"]));
    expect(first.complete).toBe(true);
    expect(items(first.changes).map((event) => event.type)).toEqual([
      "baseline",
    ]);
    const failed = items(first.partsFailed).find(
      (entry) => entry.id === sample.opened
    );
    expect(items(failed?.parts)[0]).toMatchObject({ status: "unverified" });
    expect(
      data(await fake.cli(["letters", "get", sample.opened])).complete
    ).toBe(false);
    const before = fileCalls(fake.calls).length;
    const added = letter("sample-new-waiting");
    added.messageControlData.opened = false;
    folders.INBOX.push(added);
    const second = data(await fake.cli(["sync"]));
    expect(second.complete).toBe(true);
    expect(items(second.changes)).toMatchObject([
      { id: "sample-new-waiting", type: "new_letter" },
    ]);
    expect(fileCalls(fake.calls)).toHaveLength(before);
    const output = path.join(fake.directory, "unverified-export");
    const exported = data(
      await fake.cli(["letters", "export", "--format", "json", "--to", output])
    );
    const missing = items(exported.missing).find(
      (entry) => entry.id === sample.opened
    );
    expect(items(missing?.parts)[0]).toMatchObject({ status: "unverified" });
    const copied = record(
      await Bun.file(path.join(output, "mailbox.json")).json()
    );
    const entry = items(copied.letters).find(
      (item) => record(item.letter).id === sample.opened
    );
    const part = items(entry?.parts).find(
      (item) => item.status === "unverified"
    );
    const file = string(part?.file);
    expect(file !== undefined && existsSync(path.join(output, file))).toBe(
      true
    );
  } finally {
    await fake.clean();
  }
});

test("a failed attachment is tried again after a complete sync", async () => {
  const fake = await start({ ...scenario(), fileFault: "wrong_hash" });
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    expect(data(await fake.cli(["sync"])).complete).toBe(true);
    const files = fileCalls(fake.calls).length;
    fake.setup.fileFault = undefined;
    const second = data(await fake.cli(["sync"]));
    expect(second.partsFailed).toEqual([]);
    expect(fileCalls(fake.calls)).toHaveLength(files + 2);
    expect(
      data(await fake.cli(["letters", "get", sample.opened])).complete
    ).toBe(true);
  } finally {
    await fake.clean();
  }
});
