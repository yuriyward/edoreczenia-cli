import { expect, test } from "bun:test";
import { lstat, writeFile } from "node:fs/promises";
import path from "node:path";

import type { RefreshFault } from "./fake-auth.ts";
import { isLogout, scenario } from "./fake-portal.ts";
import { failure, publicDebug, start, waitFor } from "./harness.ts";
import { cookies, sample } from "./sample.ts";

const listing = ["letters", "list", "--live", "--debug"];
const status = ["auth", "status"];

test("imports a scoped cookie file, skips nameless cookies and reports a company mailbox", async () => {
  const fake = await start({ ...scenario(), company: true });
  try {
    expect((await fake.cli(status)).stdout).toContain('"state":"signed_out"');
    const data = cookies();
    data.cookies.unshift({ ...data.cookies[0], name: "", value: "nameless" });
    const file = path.join(fake.directory, "sample-cookies.json");
    await writeFile(file, JSON.stringify(data), { mode: 0o600 });
    const imported = await fake.cli([
      "auth",
      "import",
      "--cookies",
      file,
      "--debug",
    ]);
    expect(imported.code).toBe(0);
    publicDebug(imported.stderr);
    expect((await fake.cli(status)).stdout).toContain(
      '"hasCompanyMailbox":true'
    );
    const info = await lstat(path.join(fake.state, "session.db"));
    expect(info.mode & 0o777).toBe(0o600);
    expect((await lstat(fake.state)).mode & 0o777).toBe(0o700);
    expect(fake.calls.some((call) => call.path.includes(sample.company))).toBe(
      false
    );
  } finally {
    await fake.clean();
  }
});

test("incomplete cookies are rejected locally and ambiguous accounts never enter a mailbox", async () => {
  const fake = await start({ ...scenario(), personal: 2 });
  try {
    const data = cookies();
    data.cookies.pop();
    failure(
      await fake.cli(
        ["auth", "import", "--cookies", "-"],
        JSON.stringify(data)
      ),
      "COOKIES_INCOMPLETE"
    );
    expect(fake.calls).toHaveLength(0);
    const wrongPath = cookies().cookies.map((cookie) => ({
      ...cookie,
      path: "/app",
    }));
    failure(
      await fake.cli(
        ["auth", "import", "--cookies", "-"],
        JSON.stringify(wrongPath)
      ),
      "COOKIES_INCOMPLETE"
    );
    const ambiguous = await fake.signIn();
    failure(ambiguous, "PERSONAL_MAILBOX_REQUIRED");
    expect(ambiguous.stderr).toContain('"entry":2');
    expect((await fake.cli(status)).stdout).toContain('"alive":false');
    expect(fake.calls.some((call) => call.path.includes("/api/beuis"))).toBe(
      false
    );
  } finally {
    await fake.clean();
  }
});

test("concurrent processes renew once and status reads during the write lock", async () => {
  const setup = { ...scenario(), accessSeconds: 1 };
  const fake = await start(setup);
  const release = Promise.withResolvers<undefined>();
  try {
    expect((await fake.signIn()).code).toBe(0);
    fake.setup.refreshHold = release.promise;
    const first = fake.spawn(listing);
    await waitFor(() => fake.setup.refreshes === 1);
    const second = fake.spawn(listing);
    expect((await fake.cli(status)).code).toBe(0);
    expect(fake.setup.refreshes).toBe(1);
    release.resolve();
    const [one, two] = await Promise.all([first.output, second.output]);
    expect(one.code).toBe(0);
    expect(two.code).toBe(0);
    expect(fake.setup.refreshes).toBe(1);
  } finally {
    release.resolve();
    await fake.clean();
  }
});

test("killing the lock holder releases SQLite for another process", async () => {
  const fake = await start({ ...scenario(), accessSeconds: 1 });
  const release = Promise.withResolvers<undefined>();
  try {
    expect((await fake.signIn()).code).toBe(0);
    fake.setup.refreshHold = release.promise;
    const killed = fake.spawn(listing);
    await waitFor(() => fake.setup.refreshes === 1);
    killed.proc.kill("SIGKILL");
    expect((await killed.output).code).not.toBe(0);
    fake.setup.refreshHold = undefined;
    expect((await fake.cli(listing)).code).toBe(0);
    expect(fake.setup.refreshes).toBe(2);
  } finally {
    release.resolve();
    await fake.clean();
  }
});

test("logout racing a renewal clears the generation after the renewal", async () => {
  const fake = await start({ ...scenario(), accessSeconds: 1 });
  const release = Promise.withResolvers<undefined>();
  try {
    expect((await fake.signIn()).code).toBe(0);
    fake.setup.refreshHold = release.promise;
    const held = fake.spawn(listing);
    await waitFor(() => fake.setup.refreshes === 1);
    const logout = fake.spawn(["auth", "logout", "--debug"]);
    expect(fake.calls.some(isLogout)).toBe(false);
    release.resolve();
    const [renewed, ended] = await Promise.all([held.output, logout.output]);
    expect(renewed.code).toBe(0);
    expect(ended.stdout).toContain('"server":"confirmed"');
    publicDebug(ended.stderr);
    expect(fake.setup.logoutCalls).toBe(1);
    expect((await fake.cli(status)).stdout).toContain('"state":"logout"');
    failure(await fake.cli(listing), "SESSION_REQUIRED");
  } finally {
    release.resolve();
    await fake.clean();
  }
});

const outages: RefreshFault[] = [
  "invalid_grant",
  "503",
  "429",
  "maintenance",
  "timeout",
];
test.each(outages)(
  "preserves the session across %s",
  async (refreshFault) => {
    const fake = await start({ ...scenario(), accessSeconds: 1 });
    try {
      expect((await fake.signIn()).code).toBe(0);
      fake.setup.refreshFault = refreshFault;
      fake.setup.cookieFault = true;
      failure(await fake.cli(listing), "PORTAL_UNAVAILABLE");
      const kept = await fake.cli(status);
      expect(kept.stdout).toContain('"signedInAt"');
      expect(kept.stdout).not.toContain('"refused"');
      fake.setup.refreshFault = undefined;
      expect((await fake.cli(listing)).code).toBe(0);
    } finally {
      await fake.clean();
    }
  },
  40_000
);

test("only invalid_grant and redirect together end a server-refused session", async () => {
  const fake = await start({ ...scenario(), accessSeconds: 1 });
  try {
    expect((await fake.signIn()).code).toBe(0);
    fake.setup.refreshFault = "503";
    fake.setup.cookieRefused = true;
    failure(await fake.cli(listing), "PORTAL_UNAVAILABLE");
    fake.setup.refreshFault = "invalid_grant";
    failure(await fake.cli(listing), "SESSION_ENDED");
    expect((await fake.cli(status)).stdout).toContain('"state":"refused"');
    failure(await fake.cli(listing), "SESSION_ENDED");
  } finally {
    await fake.clean();
  }
});

test("a successful cookie fallback renews an invalid refresh token", async () => {
  const fake = await start({
    ...scenario(),
    accessSeconds: 1,
    refreshFault: "invalid_grant",
  });
  try {
    expect((await fake.signIn()).code).toBe(0);
    expect((await fake.cli(listing)).code).toBe(0);
    expect(fake.setup.refreshes).toBe(1);
    expect((await fake.cli(status)).stdout).not.toContain(
      '"lastRenewalAt":null'
    );
  } finally {
    await fake.clean();
  }
});

test("an unconfirmed logout clears local state, and usage errors keep inputs private", async () => {
  const fake = await start({ ...scenario(), logoutRefused: true });
  try {
    expect((await fake.signIn()).code).toBe(0);
    failure(
      await fake.cli(["auth", "logout", "--debug"]),
      "LOGOUT_UNCONFIRMED"
    );
    expect((await fake.cli(status)).stdout).toContain('"state":"logout"');
    failure(await fake.cli(["letters", "download", sample.opened]), "USAGE", 2);
    failure(await fake.cli(["--debug", `--${sample.access}`]), "USAGE", 2);
    expect(fake.setup.logoutCalls).toBe(1);
  } finally {
    await fake.clean();
  }
});
