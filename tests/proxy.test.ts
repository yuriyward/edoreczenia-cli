import { expect, test } from "bun:test";
import path from "node:path";

import { discoveryPath, mailboxPath, oidcPath } from "../src/protocol.ts";
import { fakePortal } from "./fake-portal.ts";
import { failure, start } from "./harness.ts";
import { cookies, sample } from "./sample.ts";

test("the configured proxy carries sign-in, lists and file requests and fails closed", async () => {
  const direct = await start();
  const upstream = fakePortal();
  const proxyCalls: string[] = [];
  const proxy = Bun.serve({
    async fetch(request) {
      const url = new URL(request.url);
      proxyCalls.push(url.pathname);
      const target = new URL(url.pathname + url.search, upstream.server.url);
      const headers = new Headers(request.headers);
      headers.delete("proxy-authorization");
      const init: BunFetchRequestInit = {
        body: request.body,
        headers,
        method: request.method,
        // @ts-expect-error Bun 1.4.4 supports false for direct requests.
        proxy: false,
        redirect: "manual",
      };
      return await fetch(target, init);
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  const proxyUrl = new URL(proxy.url);
  proxyUrl.username = "sample-proxy-user";
  proxyUrl.password = "sample-proxy-secret";
  const proxyEnv = {
    ...process.env,
    EDORECZENIA_PROXY: proxyUrl.href,
    NO_PROXY: "*",
    no_proxy: "*",
  };
  try {
    const imported = await direct.spawn(
      ["--debug", "auth", "import", "--cookies", "-"],
      JSON.stringify(cookies()),
      proxyEnv
    ).output;
    expect(imported.code).toBe(0);
    expect(imported.stderr).not.toContain(proxyUrl.password);
    const dir = path.join(direct.directory, "received");
    const downloaded = await direct.spawn(
      [
        "--proxy",
        proxyUrl.href,
        "--debug",
        "letters",
        "download",
        sample.opened,
        "--to",
        dir,
      ],
      undefined,
      {
        ...proxyEnv,
        EDORECZENIA_PROXY: "http://127.0.0.1:1",
      }
    ).output;
    expect(downloaded.code).toBe(0);
    expect(downloaded.stderr).not.toContain(proxyUrl.password);
    for (const route of [
      `${oidcPath}/auth`,
      `${oidcPath}/token`,
      discoveryPath,
      `${mailboxPath}/messages`,
      `${mailboxPath}/${sample.mailbox}/messages/${sample.opened}/attachments/${sample.attachment}`,
    ]) {
      expect(proxyCalls).toContain(route);
    }
    expect(direct.calls).toHaveLength(0);
    const before = upstream.calls.length;
    await proxy.stop(true);
    const failed = await direct.spawn(
      ["--debug", "letters", "list", "--live"],
      undefined,
      proxyEnv
    ).output;
    failure(failed, "PORTAL_UNAVAILABLE");
    expect(failed.stderr).toContain("foreign addresses");
    expect(failed.stderr).not.toContain(proxyUrl.password);
    expect(direct.calls).toHaveLength(0);
    expect(upstream.calls).toHaveLength(before);
  } finally {
    await proxy.stop(true);
    await upstream.server.stop(true);
    await direct.clean();
  }
});

test("an explicitly empty proxy flag is rejected before running a command", async () => {
  const fake = await start();
  try {
    const result = await fake.spawn(
      ["--proxy", "", "auth", "status"],
      undefined,
      {
        ...process.env,
        EDORECZENIA_PROXY: "http://127.0.0.1:1",
      }
    ).output;
    failure(result, "USAGE", 2);
    expect(fake.calls).toHaveLength(0);
  } finally {
    await fake.clean();
  }
});
