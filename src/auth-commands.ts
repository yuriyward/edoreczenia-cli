import { CommanderError } from "commander";
import type { Command } from "commander";

import { CliError, importCommand } from "./errors.ts";
import { keep } from "./keep.ts";
import type { QrClock } from "./qr-clock.ts";
import { qrStdin } from "./qr-input.ts";
import type { QrInput } from "./qr-input.ts";
import { qrLogin } from "./qr-login.ts";
import type { QrEvent, QrOptions } from "./qr-login.ts";
import { SessionStore } from "./session-store.ts";
import { Sessions } from "./session.ts";
import { Portal } from "./transport.ts";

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

interface AuthContext {
  directory: string;
  online: () => { portal: Portal; sessions: Sessions };
}

export const registerAuth = (
  program: Command,
  context: () => AuthContext,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- JSON is formatted by the CLI.
  emit: (data: unknown) => void,
  emitQr: (event: QrEvent) => Promise<void>,
  clock: QrClock,
  input: QrInput = qrStdin
): void => {
  const auth = program
    .command("auth")
    .description("Sign in, import, inspect or end a personal session");
  auth
    .command("login")
    .description("Sign in with mObywatel and stream JSON events")
    .option(
      "--qr <file.png>",
      "Publish the private QR picture at this new path"
    )
    .option("--wait <minutes>", "Time limit in minutes, up to 25", "15")
    .option(
      "--choose <id>",
      "Choose an id from choice_needed, or use - to answer on stdin"
    )
    .action(async (options: QrOptions) => {
      const signedIn = await qrLogin(
        options,
        () => context().online(),
        clock,
        emitQr,
        input
      );
      if (!signedIn) {
        throw new CommanderError(1, "qr.failed", "");
      }
    });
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
          new Portal()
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
};
