import { expect, test } from "bun:test";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { openLetter } from "../src/open-letter.ts";
import { mailboxPath } from "../src/protocol.ts";
import { Portal } from "../src/transport.ts";
import { start } from "./harness.ts";
import { full, letter, sample } from "./sample.ts";

const reply = (request: IncomingMessage, response: ServerResponse) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname === `${mailboxPath}/numberMessages`) {
    response.end(
      JSON.stringify([
        { label: "INBOX", total: 1 },
        { label: "SENT", total: 0 },
      ])
    );
    return;
  }
  const messages =
    url.searchParams.get("label") === "INBOX" ? [letter(sample.closed)] : [];
  response.end(JSON.stringify({ messages, total: messages.length }));
};

test("a dropped opening connection is never retried by Bun", async () => {
  let openings = 0;
  let listed = 0;
  const server = createServer((request, response) => {
    request.resume();
    response.setHeader("Content-Type", "application/json");
    if (request.url?.endsWith("?format=full") === true) {
      openings += 1;
      if (openings === 1) {
        request.socket.destroy();
      } else {
        response.end(JSON.stringify(full(sample.closed)));
      }
      return;
    }
    listed += 1;
    reply(request, response);
  });
  const workspace = await start();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Node supports both TCP sockets and named pipes.
    if (address === null || typeof address === "string") {
      throw new Error("The TCP test portal did not start.");
    }
    const base = `http://127.0.0.1:${address.port}`;
    const portal = new Portal({ app: base, dashboard: base });
    const client = portal.mailbox({ address: sample.mailbox }, sample.access);
    const result = await openLetter(
      workspace.state,
      sample.mailbox,
      sample.closed,
      true,
      client
    );
    expect(listed).toBeGreaterThan(0);
    expect(openings).toBe(1);
    expect(result.result).toBe("unknown");
  } finally {
    server.closeAllConnections();
    server.close();
    await workspace.clean();
  }
});
