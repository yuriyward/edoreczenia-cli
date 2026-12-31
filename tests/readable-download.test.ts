import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import path from "node:path";

import { data, items } from "./archive-assert.ts";
import { start } from "./harness.ts";
import { readableFixture } from "./readable-fixture.ts";
import { attachmentBytes, sample } from "./sample.ts";

test("download keeps readable Polish filenames, extensions, and distinct proof files", async () => {
  const fake = await start(readableFixture());
  try {
    const imported = await fake.signIn();
    expect(imported.code).toBe(0);
    const directory = path.join(fake.directory, "download");
    const result = data(
      await fake.cli(["letters", "download", sample.opened, "--to", directory])
    );
    expect(result.complete).toBe(true);
    const saved = await readdir(directory);
    expect(saved).toContain("Załącznik Łódź.pdf");
    expect(saved).toContain("Załącznik Łódź (2).pdf");
    expect(saved).toContain("ukryty.pdf");
    expect(saved).not.toContain("..");
    const long = saved.find((name) => name.startsWith("Ż")) ?? "";
    expect(long.endsWith(".pdf")).toBe(true);
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(140);
    expect(
      await Bun.file(path.join(directory, "Załącznik Łódź (2).pdf")).text()
    ).toBe(attachmentBytes.toString());
    const proofs = await readdir(path.join(directory, "proofs"));
    expect(proofs.toSorted()).toEqual(["D.1 (2).xml", "D.1.pdf", "D.1.xml"]);
    expect(items(result.proofs).map((part) => part.file)).toContain(
      "proofs/D.1.pdf"
    );
  } finally {
    await fake.clean();
  }
});
