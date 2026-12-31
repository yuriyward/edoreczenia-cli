import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { lstat } from "node:fs/promises";
import path from "node:path";

import { archiveLock } from "../src/archive-db.ts";
import { listRequest } from "../src/mailbox-gate.ts";
import { mailboxPath, origins, record } from "../src/protocol.ts";
import { Portal } from "../src/transport.ts";
import { isUnopenedContent, scenario } from "./fake-portal.ts";
import { failure, publicDebug, start } from "./harness.ts";
import { sample } from "./sample.ts";
import type { Closed, FileFault } from "./sample.ts";

const variants: Closed[] = ["false", "missing", "deemed", "stub"];

test.each(variants)(
  "every command preserves the unopened letter (%s)",
  async (variant) => {
    const fake = await start({ ...scenario(), duplicate: true, variant });
    try {
      expect((await fake.cli(["--help"])).stdout).toContain("Examples");
      expect((await fake.signIn()).code).toBe(0);
      expect((await fake.cli(["auth", "status"])).code).toBe(0);
      const first = await fake.cli([
        "letters",
        "list",
        "--live",
        "--limit",
        "1",
      ]);
      expect(first.code).toBe(0);
      expect(record(record(JSON.parse(first.stdout)).data).nextCursor).toBe(
        "received:1"
      );
      const second = await fake.cli([
        "letters",
        "list",
        "--live",
        "--cursor",
        "received:1",
      ]);
      expect(second.stdout).toContain(sample.opened);
      const sent = await fake.cli([
        "letters",
        "list",
        "--live",
        "--folder",
        "sent",
        "--limit",
        "1",
      ]);
      expect(sent.stdout).toContain('"nextCursor":"sent:1"');
      expect(
        (await fake.cli(["letters", "list", "--live", "--cursor", "sent:1"]))
          .stdout
      ).toContain(sample.closed);
      const deniedGet = await fake.cli([
        "letters",
        "get",
        sample.closed,
        "--live",
        "--debug",
      ]);
      failure(deniedGet, "LETTER_UNOPENED");
      expect(deniedGet.stderr).toContain(sample.closed);
      const destination = path.join(fake.directory, "closed");
      failure(
        await fake.cli([
          "letters",
          "download",
          sample.closed,
          "--to",
          destination,
        ]),
        "LETTER_UNOPENED"
      );
      expect(existsSync(destination)).toBe(false);
      expect(
        (await fake.cli(["letters", "get", sample.opened, "--live"])).stdout
      ).toContain(sample.text);
      expect(
        (await fake.cli(["letters", "get", sample.sent, "--live"])).stdout
      ).toContain(sample.text);
      const receipt = await fake.cli([
        "letters",
        "download",
        sample.opened,
        "--to",
        path.join(fake.directory, "readable"),
        "--debug",
      ]);
      expect(receipt.code).toBe(0);
      expect(receipt.stdout).toContain('"complete":true');
      expect(receipt.stdout).toContain('"zip":{"file":"letter.zip"');
      const attachmentPath = `${mailboxPath}/${sample.mailbox}/messages/${sample.opened}/attachments/${sample.attachment}`;
      expect(
        fake.calls.filter((call) => call.path.includes("/attachments/"))
      ).toMatchObject([{ format: null, method: "GET", path: attachmentPath }]);
      publicDebug(receipt.stderr);
      expect(receipt.stderr).not.toContain(sample.opened);
      expect((await fake.cli(["auth", "logout"])).code).toBe(0);
      expect(fake.calls.some(isUnopenedContent)).toBe(false);
    } finally {
      await fake.clean();
    }
  }
);

const checkDenied = async (result: Promise<Response>): Promise<void> => {
  try {
    await result;
  } catch (error) {
    expect(error).toMatchObject({ code: "REQUEST_NOT_ALLOWED" });
    return;
  }
  throw new Error("The gate accepted a forbidden request.");
};

test("transport refuses non-allowlisted routes and foreign capabilities before I/O", async () => {
  const fake = await start();
  try {
    const portal = new Portal(fake.bases);
    const client = portal.mailbox(
      { address: sample.mailbox, organizationId: "sample-org" },
      sample.access
    );
    const capability = await client.readable(sample.opened);
    await client.get(capability);
    await client.proofList(capability);
    const sent = await client.readable(sample.sent);
    await client.get(sent);
    const before = fake.calls.length;
    const base = `${mailboxPath}/${sample.mailbox}`;
    const readable = `${base}/messages/${sample.opened}`;
    const candidates = [
      readable,
      `${readable}?format=fullExtended`,
      `${readable}?format=metadata`,
      `${readable}?format=full&format=full`,
      `${readable},${sample.closed}?format=full`,
      `${readable}%2C${sample.closed}?format=full`,
      `${base}/threads/thread-01`,
      `${base}/numberMessages`,
      `${readable}/attachments/other-attachment`,
      `${base}/evidences/purde/other-proof`,
      `${mailboxPath}/different-mailbox/messages/${sample.opened}?format=full`,
    ];
    await Promise.all(
      candidates.map(async (route) => {
        await checkDenied(
          client.request({
            method: "GET",
            readable: capability,
            url: new URL(route, origins.dashboard),
          })
        );
      })
    );
    const url = new URL(`${readable}?format=full`, origins.dashboard);
    await checkDenied(
      client.request({ method: "GET", readable: { id: capability.id }, url })
    );
    const foreign = portal.mailbox(
      { address: sample.mailbox, organizationId: "sample-org" },
      sample.access
    );
    await checkDenied(
      foreign.request({ method: "GET", readable: capability, url })
    );
    const missingFormat = listRequest(
      { address: sample.mailbox, organizationId: "sample-org" },
      "received",
      0,
      10
    );
    missingFormat.url.searchParams.delete("format");
    await checkDenied(client.request(missingFormat));
    const wrongMailbox = listRequest(
      { address: sample.company, organizationId: "sample-org" },
      "received",
      0,
      10
    );
    await checkDenied(client.request(wrongMailbox));
    expect(fake.calls).toHaveLength(before);
  } finally {
    await fake.clean();
  }
});

const downloads: [FileFault, boolean, string][] = [
  ["wrong_hash", false, "failed"],
  ["attachments_absent", false, "failed"],
  ["short_body", false, "failed"],
  ["missing_proof", false, "missing"],
  ["proof_html_root", false, "failed"],
  ["proof_html_type", false, "failed"],
  ["zip_large", true, "too_large"],
  ["zip_damaged", true, "failed"],
  ["proof_list_down", false, "failed"],
  ["unverified", false, "unverified"],
];

test.each(downloads)(
  "download receipt with %s",
  async (fileFault, complete, expected) => {
    const fake = await start({ ...scenario(), fileFault });
    try {
      expect((await fake.signIn()).code).toBe(0);
      const dir = path.join(fake.directory, "download");
      const args = ["letters", "download", sample.opened, "--to", dir];
      const receipt = await fake.cli(args);
      expect(receipt.code).toBe(0);
      const data = record(record(JSON.parse(receipt.stdout)).data);
      expect(data.complete).toBe(complete);
      expect(data.attachmentList).toBe(
        fileFault === "attachments_absent" ? "failed" : "ok"
      );
      expect(receipt.stdout).toContain(`"${expected}"`);
      expect((await lstat(dir)).mode & 0o777).toBe(0o700);
      failure(await fake.cli(args), "OUTPUT_EXISTS");
      if (fileFault === "zip_damaged" || fileFault === "zip_large") {
        expect(record(data.zip).status).toBe(expected);
        expect(existsSync(path.join(dir, "letter.zip"))).toBe(false);
      }
    } finally {
      await fake.clean();
    }
  }
);

test("live downloads can run while a sync holds the archive lock", async () => {
  const fake = await start();
  try {
    expect((await fake.signIn()).code).toBe(0);
    const release = archiveLock(fake.state, "bun run src/cli.ts sync");
    try {
      const result = await fake.cli([
        "letters",
        "download",
        sample.opened,
        "--to",
        path.join(fake.directory, "download"),
      ]);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('"complete":true');
    } finally {
      release();
    }
  } finally {
    await fake.clean();
  }
});
