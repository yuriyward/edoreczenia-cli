import { expect, test } from "bun:test";
import path from "node:path";

import { ArchiveDb } from "../src/archive-db.ts";
import { string } from "../src/protocol.ts";
import { data, fileCalls, items } from "./archive-assert.ts";
import { start } from "./harness.ts";
import { readableFixture } from "./readable-fixture.ts";
import { attachmentBytes, sample } from "./sample.ts";

test("local get supplies original names and absolute paths to stored attachments and proofs", async () => {
  const fake = await start(readableFixture());
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    expect(data(await fake.cli(["sync"])).complete).toBe(true);
    await fake.server.stop(true);
    const parts = items(
      data(await fake.cli(["letters", "get", sample.opened])).parts
    );
    const duplicates = parts.filter(
      (part) => part.name === "Załącznik Łódź.pdf"
    );
    expect(duplicates).toHaveLength(2);
    expect(duplicates[0].file).not.toBe(duplicates[1].file);
    const attachment = string(duplicates[0].file) ?? "";
    expect(path.isAbsolute(attachment)).toBe(true);
    expect(await Bun.file(attachment).text()).toBe(attachmentBytes.toString());
    const proof = parts.find((part) => part.id === "sample-dated-pdf");
    expect(proof).toMatchObject({
      name: "D.1",
      proofDate: "2026-12-31T08:20:00Z",
    });
    const pdf = string(proof?.file) ?? "";
    expect(path.isAbsolute(pdf)).toBe(true);
    expect(await Bun.file(pdf).slice(0, 5).text()).toBe("%PDF-");
  } finally {
    await fake.clean();
  }
});

test("sync backfills proof dates for an old archived letter without fetching its files again", async () => {
  const setup = readableFixture();
  setup.mailbox.folders.INBOX[2].messageMetadata.submissionDate =
    "2024-01-01T10:00:00Z";
  const fake = await start(setup);
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    expect(data(await fake.cli(["sync"])).complete).toBe(true);
    const db = new ArchiveDb(fake.state, true);
    try {
      const legacy = db
        .parts(sample.opened)
        .find((part) => part.id === "sample-dated-xml");
      if (!legacy) {
        throw new Error("Missing synthetic proof.");
      }
      db.putPart(sample.opened, { ...legacy, proofDate: undefined });
    } finally {
      db.close();
    }
    const before = fileCalls(fake.calls).length;
    expect(data(await fake.cli(["sync"])).changes).toEqual([]);
    expect(fileCalls(fake.calls)).toHaveLength(before);
    const parts = items(
      data(await fake.cli(["letters", "get", sample.opened])).parts
    );
    expect(parts.find((part) => part.id === "sample-dated-xml")).toMatchObject({
      proofDate: "2026-12-31T08:15:00Z",
    });
  } finally {
    await fake.clean();
  }
});
