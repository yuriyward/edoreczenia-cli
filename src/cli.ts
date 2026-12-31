#!/usr/bin/env bun

import { homedir } from "node:os";
import path from "node:path";

import { Command, CommanderError } from "commander";

import { version } from "../package.json";
import { ArchiveDb } from "./archive-db.ts";
import type { ArchiveCheckpoint } from "./archive-parts.ts";
import {
  CliError,
  command,
  downloadCommand,
  getCommand,
  importCommand,
  listCommand,
  syncCommand,
  usage,
} from "./errors.ts";
import { keep } from "./keep.ts";
import { decimal, registerLetters } from "./letter-commands.ts";
import type { BaseUrls } from "./protocol.ts";
import { configuredProxy, proxyUrl } from "./proxy-option.ts";
import { SessionStore } from "./session-store.ts";
import { Sessions, stateFailure } from "./session.ts";
import { sync } from "./sync.ts";
import { Portal } from "./transport.ts";

const prefix = { schemaVersion: 1 };

// oxlint-disable-next-line anti-slop/no-unknown-returns -- Validate data received at the JSON boundary.
const cookieInput = async (filename: string): Promise<unknown> => {
  try {
    return await (filename === "-" ? Bun.stdin : Bun.file(filename)).json();
  } catch {
    throw new CliError(
      "COOKIE_INPUT_INVALID",
      "Supply a readable JSON cookie export.",
      importCommand
    );
  }
};

const invocationError = (error: CommanderError): CliError => {
  const required = new Map([
    ["option '--cookies <file>'", importCommand],
    ["option '--to <folder>'", downloadCommand],
    ["option '--live'", `${command} letters --help`],
    ["argument 'id'", `${command} letters --help`],
  ]);
  if (
    error.code === "commander.missingMandatoryOptionValue" ||
    error.code === "commander.missingArgument"
  ) {
    for (const [option, recovery] of required) {
      if (error.message.includes(option)) {
        return usage(`Supply the required ${option}.`, recovery);
      }
    }
  }
  return usage("Unknown or incomplete command or option.");
};

interface Output {
  stdout: (data: string) => void;
  stderr: (data: string) => void;
}

const terminal: Output = {
  stderr: (data) => {
    process.stderr.write(data);
  },
  stdout: (data) => {
    process.stdout.write(data);
  },
};

const programFor = (
  output: Output,
  bases?: BaseUrls,
  checkpoint?: ArchiveCheckpoint
): Command => {
  const program = new Command("edoreczenia-cli")
    .description(
      "Read your personal e-Doręczenia mailbox. JSON results go to stdout and errors to stderr."
    )
    .version(version)
    .option("--state-dir <path>", "Use an owner-only session directory")
    .option(
      "--proxy <url>",
      "HTTP or HTTPS proxy (or EDORECZENIA_PROXY)",
      proxyUrl
    )
    .option(
      "--debug",
      "Show request methods, hosts, masked paths and status on stderr"
    )
    .configureOutput({
      writeErr: () => {
        /* empty */
      },
      writeOut: output.stdout,
    })
    .exitOverride()
    .addHelpText(
      "after",
      `
Examples
  ${command} auth import --cookies -
  ${syncCommand}
  ${command} changes --after 0
  ${listCommand} --folder received
  ${getCommand}
  ${downloadCommand}
  ${command} letters --help
`
    );
  const context = () => {
    const { stateDir, debug, proxy } = program.opts<{
      stateDir?: string;
      proxy?: URL;
      debug?: boolean;
    }>();
    const directory =
      stateDir ??
      path.join(
        process.env.XDG_STATE_HOME ?? path.join(homedir(), ".local", "state"),
        "edoreczenia-cli"
      );
    const online = () => {
      const portal = new Portal(
        bases,
        debug === true
          ? (line) => {
              output.stderr(`${line}\n`);
            }
          : undefined,
        configuredProxy(proxy)
      );
      return {
        portal,
        sessions: new Sessions(new SessionStore(directory), portal),
      };
    };
    const mailbox = async (recovery: string) => {
      const { portal, sessions } = online();
      const session = await sessions.forLetters(recovery);
      const { address } = session.mailbox;
      const access = async () => {
        const current = await sessions.forLetters(recovery);
        if (current.mailbox.address !== address) {
          throw new CliError(
            "SESSION_CHANGED",
            "The personal mailbox changed during this command.",
            recovery
          );
        }
        return current.tokens.access;
      };
      return {
        address,
        client: portal.mailbox(session.mailbox, access, recovery),
      };
    };
    return { directory, mailbox, online };
  };
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Validate data received at the JSON boundary.
  const emit = (data: unknown): void => {
    output.stdout(
      `${JSON.stringify({ ...prefix, data, status: "success" })}\n`
    );
  };

  const auth = program
    .command("auth")
    .description("Import, inspect or end a personal session");
  auth
    .command("import")
    .description("Import browser cookies and select the personal mailbox")
    .requiredOption(
      "--cookies <file>",
      "Read the cookie JSON from a file or from stdin with -"
    )
    .action(async ({ cookies }: { cookies: string }) => {
      emit(
        await context()
          .online()
          .sessions.import(await cookieInput(cookies))
      );
    });
  auth
    .command("status")
    .description("Show saved session state without contacting the portal")
    .action(() => {
      emit(
        new Sessions(
          new SessionStore(context().directory),
          new Portal(bases)
        ).status()
      );
    });
  auth
    .command("logout")
    .description("End the portal session and clear the local session")
    .action(async () => {
      emit(await context().online().sessions.logout());
    });

  auth
    .command("keep")
    .description("Renew the saved session until it ends")
    .action(async () => {
      const { directory, online } = context();
      const { sessions } = online();
      emit(await keep(directory, sessions));
    });

  program
    .command("sync")
    .description("Update the local copy of the personal mailbox")
    .action(async () => {
      const { directory, mailbox } = context();
      const { address, client } = await mailbox(syncCommand);
      emit(
        await sync(
          directory,
          address,
          client,
          (message) => {
            output.stderr(`${message}\n`);
          },
          checkpoint
        )
      );
    });

  program
    .command("changes")
    .description("Read recorded mailbox changes from the local copy")
    .option("--after <seq>", "Return changes after this sequence", "0")
    .action(({ after }: { after: string }) => {
      const seq = decimal(after);
      if (!Number.isSafeInteger(seq)) {
        throw usage(
          "Supply a non-negative sequence number.",
          `${command} changes --help`
        );
      }
      const db = new ArchiveDb(context().directory);
      try {
        const changes = db.changes(seq);
        emit({ changes, nextAfter: changes.at(-1)?.seq ?? seq });
      } finally {
        db.close();
      }
    });

  registerLetters(program, context, emit);
  return program;
};

export const run = async (
  argv: string[],
  bases?: BaseUrls,
  output: Output = terminal,
  checkpoint?: ArchiveCheckpoint
): Promise<number> => {
  const program = programFor(output, bases, checkpoint);
  try {
    await program.parseAsync(argv, { from: "user" });
    return 0;
  } catch (error) {
    if (error instanceof CommanderError && error.exitCode === 0) {
      return 0;
    }
    let failure = stateFailure();
    if (error instanceof CliError) {
      failure = error;
    } else if (error instanceof CommanderError) {
      failure = invocationError(error);
    }
    output.stderr(
      `${JSON.stringify({
        ...prefix,
        code: failure.code,
        message: failure.message,
        recovery: failure.recovery,
        status: "error",
        ...failure.details,
      })}\n`
    );
    return failure.exitCode;
  }
};

if (import.meta.main) {
  process.exitCode = await run(process.argv.slice(2));
}
