import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { run } from "../src/cli.ts";
import type { JsonObject } from "../src/protocol.ts";
import type { QrInput } from "../src/qr-input.ts";
import { fakeQr, qrOutput } from "./fake-qr.ts";
import { controlClock } from "./qr-clock.ts";
import { cookies } from "./sample.ts";

export const qrHarness = async (
  plan?: Parameters<typeof fakeQr>[0],
  control = controlClock()
) => {
  const fake = fakeQr(plan);
  const directory = await mkdtemp(path.join(tmpdir(), "edor-qr-test-"));
  const state = path.join(directory, "state");
  const png = path.join(directory, "picture.png");

  const cli = async (
    args: string[],
    observer?: (event: JsonObject) => void,
    input?: QrInput
  ) => {
    let stdout = "";
    let stderr = "";
    const code = await run(
      ["--state-dir", state, ...args],
      fake.bases,
      {
        input,
        stderr: (line) => {
          stderr += line;
        },
        stdout: (line) => {
          stdout += line;
          if (observer) {
            const [event] = qrOutput(line);
            observer(event);
          }
        },
      },
      undefined,
      control.clock
    );
    return { code, events: qrOutput(stdout), stderr, stdout };
  };

  const spawn = (args: string[], input?: string, env = process.env) => {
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
        env: { ...env, EDOR_TEST_QR_BASE: fake.bases.mobile },
        stderr: "pipe",
        stdin: input === undefined ? "ignore" : new Blob([input]),
        stdout: "pipe",
      }
    );
    const output = (async () => {
      const [code, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return { code, events: qrOutput(stdout), stderr, stdout };
    })();
    return { output, proc };
  };

  return {
    ...control,
    ...fake,
    clean: async () => {
      await fake.server.stop(true);
      await rm(directory, { force: true, recursive: true });
    },
    cli,
    png,
    qr: async (
      extra: string[] = [],
      observer?: (event: JsonObject) => void,
      input?: QrInput
    ) =>
      await cli(
        ["--debug", "auth", "login", "--qr", png, ...extra],
        observer,
        input
      ),
    signIn: async () =>
      await spawn(
        ["auth", "import", "--cookies", "-"],
        JSON.stringify(cookies())
      ).output,
    spawn,
    state,
  };
};

export type QrRun = Awaited<
  ReturnType<Awaited<ReturnType<typeof qrHarness>>["qr"]>
>;
