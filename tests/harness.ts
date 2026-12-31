import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { fakePortal } from "./fake-portal.ts";
import type { Scenario } from "./fake-portal.ts";
import { cookies, sample } from "./sample.ts";

export const start = async (setup?: Scenario) => {
  const directory = await mkdtemp(path.join(tmpdir(), "edor-test-"));
  const fake = fakePortal(setup);
  const state = path.join(directory, "state");
  const spawn = (args: string[], stdin?: string, env = process.env) => {
    const proc = Bun.spawn(
      [
        process.execPath,
        "tests/fake-cli.ts",
        fake.bases.dashboard,
        fake.bases.app,
        "--state-dir",
        state,
        ...args,
      ],
      {
        env,
        stderr: "pipe",
        stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
        stdout: "pipe",
      }
    );
    const readOutput = async () => {
      const [code, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return { code, stderr, stdout };
    };
    const output = readOutput();
    return { output, proc };
  };
  const cli = async (args: string[], stdin?: string) =>
    await spawn(args, stdin).output;
  const signIn = async () =>
    await cli(["auth", "import", "--cookies", "-"], JSON.stringify(cookies()));
  const clean = async () => {
    await fake.server.stop(true);
    await rm(directory, { force: true, recursive: true });
  };
  return { ...fake, clean, cli, directory, signIn, spawn, state };
};

export type Result = Awaited<
  ReturnType<Awaited<ReturnType<typeof start>>["cli"]>
>;

const privateMarkers = [
  sample.cookie,
  sample.identity,
  sample.person,
  sample.refresh,
  sample.text,
  sample.access,
];

export const failure = (result: Result, code: string, exit = 1): void => {
  expect(result.code).toBe(exit);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("bun run src/cli.ts");
  expect(
    JSON.parse(result.stderr.trim().split("\n").at(-1) ?? "{}")
  ).toMatchObject({
    code,

    status: "error",
  });
  for (const secret of privateMarkers) {
    expect(result.stderr).not.toContain(secret);
    expect(result.stdout).not.toContain(secret);
  }
};

export const publicDebug = (text: string): void => {
  for (const secret of privateMarkers) {
    expect(text).not.toContain(secret);
  }
};

export const waitFor = async (condition: () => boolean): Promise<void> => {
  const end = Date.now() + 4000;
  while (!condition()) {
    if (Date.now() >= end) {
      throw new Error("The fake portal did not receive the expected request.");
    }
    // oxlint-disable-next-line no-await-in-loop -- Poll the fake server without busy waiting.
    await Bun.sleep(10);
  }
};
