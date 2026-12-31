import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import path from "node:path";

import { record, string } from "../src/protocol.ts";
import { data, items } from "./archive-assert.ts";
import { start } from "./harness.ts";
import { readableFixture, sampleMessage } from "./readable-fixture.ts";
import { attachmentBytes, sample } from "./sample.ts";

const directoryFor = (entries: string[], label: string): string => {
  const match = entries.find((name) => name.includes(label));
  if (match === undefined) {
    throw new Error("Missing synthetic export folder.");
  }
  return match;
};

const filesInIndex = (index: string): string[] =>
  [...index.matchAll(/\]\((?<target>[^)]+)\)/gu)].map((match) =>
    decodeURIComponent(match.groups?.target ?? "")
  );

test("Markdown export gives a dated, readable mailbox with safe files and an index", async () => {
  const fake = await start(readableFixture());
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    expect(data(await fake.cli(["sync"])).complete).toBe(true);
    await fake.server.stop(true);
    const root = path.join(fake.directory, "readable");
    const result = data(await fake.cli(["letters", "export", "--to", root]));
    expect(result.file).toBe("index.md");
    expect(result.complete).toBe(false);
    const namesAtRoot = await readdir(root);
    const entries = namesAtRoot.filter((name) => name !== "index.md");
    const detailed = directoryFor(entries, "Zaświadczenie dla Pani Żółć");
    expect(detailed).toMatch(
      /^2026-12-31 Przykładowy Urząd Łódź - Zaświadczenie dla Pani Żółć \[[a-f0-9]{8}\]$/u
    );
    const unopened = directoryFor(entries, "No subject");
    const clipped = entries.filter((entry) => entry.includes(" - ŻŻŻŻ"));
    expect(clipped).toHaveLength(2);
    expect(clipped[0]).not.toBe(clipped[1]);
    expect(clipped.every((name) => Buffer.byteLength(name) <= 140)).toBe(true);

    const index = await Bun.file(path.join(root, "index.md")).text();
    const links = filesInIndex(index);
    expect(links).toHaveLength(4);
    expect(links.slice(0, 2)).toEqual([
      `${detailed}/letter.md`,
      `${unopened}/letter.md`,
    ]);
    expect(index).toContain("letter content");
    expect(index).toContain("Last complete sync");
    const [markdown, waiting] = await Promise.all(
      links.map(async (file) => await Bun.file(path.join(root, file)).text())
    );
    expect(waiting).toContain("Letter content is unavailable.");
    expect(markdown).toContain("# Zaświadczenie dla Pani Żółć");
    expect(markdown).toContain("From: Przykładowy Urząd Łódź (sample-sender)");
    expect(markdown).toContain("To: Agnieszka Żółć (sample-mailbox)");
    expect(markdown).toContain("Case number: SP-42");
    expect(markdown).toContain("Submitted: 2026-12-30T09:30:00Z");
    expect(markdown).toContain("Received: 2026-12-31T08:00:00Z");
    expect(markdown).toContain("State: Opened");
    expect(markdown).toContain(
      "W załączeniu przekazujemy przykładowe zaświadczenie."
    );
    expect(markdown).toContain("&lt;img");
    expect(markdown).not.toContain("<img");
    expect(markdown).toContain(`· ${attachmentBytes.length} B`);
    expect(markdown).toContain("[D.1](proofs/D.1.pdf) · 2026-12-31T08:20:00Z");
    expect(markdown).not.toContain('"messageMetadata"');
    const directory = path.join(root, detailed);
    const names = await readdir(directory);
    expect(names).toContain("letter.md");
    expect(names).toContain("letter (2).md");
    expect(names).toContain("ukryty.pdf");
    expect(names).not.toContain("body.txt");
    expect(names).toContain("Załącznik Łódź (2).pdf");
    const files = filesInIndex(markdown);
    const available = await Promise.all(
      files.map(
        async (file) => await Bun.file(path.join(directory, file)).exists()
      )
    );
    expect(available.every(Boolean)).toBe(true);
  } finally {
    await fake.clean();
  }
});

test("JSON export keeps the full record and points to the copied files", async () => {
  const fake = await start(readableFixture());
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    data(await fake.cli(["sync"]));
    const directory = path.join(fake.directory, "json");
    const result = data(
      await fake.cli([
        "letters",
        "export",
        "--to",
        directory,
        "--format",
        "json",
      ])
    );
    expect(result.file).toBe("mailbox.json");
    const manifest = record(
      await Bun.file(path.join(directory, "mailbox.json")).json()
    );
    const letter = items(manifest.letters).find(
      (row) => record(row.letter).id === sample.opened
    );
    expect(record(letter?.letter)).toMatchObject({
      caseId: "SP-42",
      subject: "Zaświadczenie dla Pani Żółć",
    });
    expect(letter?.text).toBe(sampleMessage);
    const attachment = items(letter?.parts).find(
      (part) => part.id === sample.attachment
    );
    expect(attachment).toMatchObject({
      name: "Załącznik Łódź.pdf",
      status: "ok",
    });
    expect(string(attachment?.sha256)).toMatch(/^[a-f0-9]{64}$/u);
    const copied = string(attachment?.file) ?? "";
    expect(copied.endsWith("/Załącznik Łódź.pdf")).toBe(true);
    expect(await Bun.file(path.join(directory, copied)).text()).toBe(
      attachmentBytes.toString()
    );
    const waiting = items(manifest.letters).find(
      (row) => record(row.letter).id === sample.closed
    );
    expect(waiting?.missing).toMatchObject({ content: true });
  } finally {
    await fake.clean();
  }
});
