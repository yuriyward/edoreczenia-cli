import { expect, test } from "bun:test";
import { createConnection, createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";

import { qrPaths } from "../src/qr-routes.ts";
import { qrHarness } from "./qr-harness.ts";

const relay = (
  client: Socket,
  upstream: Socket,
  initial: Buffer,
  line: string
): void => {
  upstream.on("error", () => {
    client.destroy();
  });
  client.on("close", () => {
    upstream.destroy();
  });
  if (line.startsWith("CONNECT ")) {
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (initial.length > 0) {
      upstream.write(initial);
    }
  } else {
    upstream.write(line);
    upstream.write(initial);
  }
  client.pipe(upstream);
  upstream.pipe(client);
};

const startProxy = async (target: URL, permitTunnel = true) => {
  const calls: string[] = [];
  const clients = new Set<Socket>();
  const ready = Promise.withResolvers<URL>();
  const proxy = createServer((client) => {
    clients.add(client);
    client.on("error", () => {
      client.destroy();
    });
    client.on("close", () => {
      clients.delete(client);
    });
    let header = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      header = Buffer.concat([header, chunk]);
      const end = header.indexOf("\r\n\r\n");
      if (end === -1) {
        return;
      }
      client.off("data", onData);
      const boundary = header.indexOf("\r\n");
      const [method, requestTarget, version] = header
        .subarray(0, boundary)
        .toString()
        .split(" ");
      const url = URL.parse(requestTarget, target);
      calls.push(method === "CONNECT" ? method : (url?.pathname ?? ""));
      if (method === "CONNECT" && !permitTunnel) {
        client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
      const upstream = createConnection({
        host: target.hostname,
        port: Number(target.port),
      });
      if (method === "CONNECT") {
        relay(client, upstream, header.subarray(end + 4), "CONNECT ");
      } else {
        const path = url ? url.pathname + url.search : "/";
        relay(
          client,
          upstream,
          header.subarray(boundary),
          `${method} ${path} ${version}`
        );
      }
    };
    client.on("data", onData);
  });
  // oxlint-disable-next-line promise/prefer-await-to-callbacks -- Resolve after the proxy receives its ephemeral port.
  proxy.listen(0, "127.0.0.1", () => {
    const address = proxy.address();
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Node distinguishes TCP addresses from UNIX sockets here.
    if (address !== null && typeof address !== "string") {
      const { port }: AddressInfo = address;
      ready.resolve(new URL(`http://127.0.0.1:${port}`));
    }
  });
  const url = await ready.promise;
  return {
    calls,
    close: () => {
      for (const client of clients) {
        client.destroy();
      }
      proxy.close();
    },
    url,
  };
};

test("a configured proxy carries the QR HTTP requests and WebSocket upgrade even with NO_PROXY", async () => {
  const fake = await qrHarness();
  const proxy = await startProxy(fake.server.url);
  try {
    const { output } = fake.spawn(
      ["--debug", "auth", "login", "--qr", fake.png, "--wait", "0.05"],
      undefined,
      {
        ...process.env,
        EDORECZENIA_PROXY: proxy.url.href,
        NO_PROXY: "*",
        no_proxy: "*",
      }
    );
    const result = await output;
    expect(result.events.map(({ event }) => event)).toEqual([
      "code_ready",
      "confirmed",
      "signed_in",
    ]);
    expect(result.code).toBe(0);
    expect(proxy.calls).toContain(qrPaths.picture);
    expect(proxy.calls).toContain(qrPaths.info);
    expect(proxy.calls).toContain("CONNECT");
    expect(proxy.calls).toContain(qrPaths.samlArtifact);
    expect(fake.subscriptions).toEqual([1]);
  } finally {
    proxy.close();
    await fake.clean();
  }
});

test("a proxy that denies WebSocket tunnels fails QR sign-in without a direct upgrade", async () => {
  const fake = await qrHarness();
  const proxy = await startProxy(fake.server.url, false);
  try {
    const { output } = fake.spawn(
      ["auth", "login", "--qr", fake.png, "--wait", "0.1"],
      undefined,
      {
        ...process.env,
        EDORECZENIA_PROXY: proxy.url.href,
        NO_PROXY: "*",
        no_proxy: "*",
      }
    );
    const result = await output;
    expect(result.code).toBe(1);
    expect(result.events.at(-1)).toMatchObject({
      code: "STATUS_CHANNEL_UNAVAILABLE",
      event: "failed",
    });
    expect(proxy.calls.filter((call) => call === "CONNECT")).toHaveLength(5);
    expect(result.events).toHaveLength(1);
    expect(fake.calls.some(({ path }) => path.endsWith("/websocket"))).toBe(
      false
    );
    expect(await Bun.file(fake.png).exists()).toBe(false);
  } finally {
    proxy.close();
    await fake.clean();
  }
});
