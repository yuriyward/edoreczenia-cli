import { expect, test } from "bun:test";

import { ArchiveDb } from "../src/archive-db.ts";
import { openLetter } from "../src/open-letter.ts";
import { Portal } from "../src/transport.ts";
import { start } from "./harness.ts";
import { sample } from "./sample.ts";

const attempt = (directory: string) => {
  const db = new ArchiveDb(directory);
  try {
    return db.attempt(sample.closed)?.result;
  } finally {
    db.close();
  }
};

const proxyFor = (upstream: URL) =>
  Bun.serve({
    async fetch(request) {
      const target = new URL(request.url);
      const init: BunFetchRequestInit = {
        body: request.body,
        headers: request.headers,
        method: request.method,
        // @ts-expect-error Bun 1.4.4 supports false for direct requests.
        proxy: false,
        redirect: "manual",
      };
      return await fetch(
        new URL(target.pathname + target.search, upstream),
        init
      );
    },
    hostname: "127.0.0.1",
    port: 0,
  });

test.each(["renewal", "proxy"])(
  "a failed %s before dispatch records not_sent",
  async (failure) => {
    const fake = await start();
    const proxy = failure === "proxy" ? proxyFor(fake.server.url) : null;
    try {
      const portal = new Portal(fake.bases, undefined, proxy?.url);
      const access = async () => {
        if (attempt(fake.state) === "attempted") {
          if (!proxy) {
            throw new Error(
              "Sample renewal failed before the opening request."
            );
          }
          await proxy.stop(true);
        }
        return sample.access;
      };
      const client = portal.mailbox(
        { address: sample.mailbox, organizationId: "sample-org" },
        access
      );
      const result = await openLetter(
        fake.state,
        sample.mailbox,
        sample.closed,
        true,
        client
      );
      expect(result).toMatchObject({ result: "not_sent", saved: false });
      expect(attempt(fake.state)).toBe("not_sent");
      expect(fake.calls.some((call) => call.format === "full")).toBe(false);
    } finally {
      await proxy?.stop(true);
      await fake.clean();
    }
  }
);
