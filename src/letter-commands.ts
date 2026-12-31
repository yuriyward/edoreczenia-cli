import type { Command } from "commander";

import { archiveExport } from "./archive-export.ts";
import { localGet, localList, localSearch } from "./archive-read.ts";
import { download } from "./download.ts";
import {
  CliError,
  command,
  downloadCommand,
  getCommand,
  listCommand,
  openCommand,
  usage,
} from "./errors.ts";
import type { MailboxClient } from "./mailbox.ts";
import { openLetter } from "./open-letter.ts";
import { identifier, pageSize } from "./protocol.ts";
import type { Folder } from "./protocol.ts";

export interface MailboxConnection {
  address: string;
  client: MailboxClient;
}

export interface CommandContext {
  directory: string;
  mailbox: (recovery: string) => Promise<MailboxConnection>;
}

type Context = () => CommandContext;
// oxlint-disable-next-line anti-slop/no-object-parameters -- The renderer accepts several command result shapes.
type Emit = (data: object) => void;

interface ListOptions {
  folder?: string;
  cursor?: string;
  limit: string;
  live?: boolean;
}

interface PageRequest {
  folder: Folder;
  offset: number;
  limit: number;
}

export const decimal = (input: string): number =>
  /^\d+$/u.test(input) && Number.isSafeInteger(Number(input))
    ? Number(input)
    : Number.NaN;

const paging = (options: ListOptions): PageRequest => {
  const match = /^(?<folder>received|sent):(?<offset>\d+)$/u.exec(
    options.cursor ?? ""
  );
  const folder = options.folder ?? match?.groups?.folder ?? "received";
  const offset = decimal(match?.groups?.offset ?? "0");
  const limit = decimal(options.limit);
  if (
    (folder !== "received" && folder !== "sent") ||
    (options.cursor !== undefined && match?.groups?.folder !== folder) ||
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > pageSize
  ) {
    throw usage(
      "Use received or sent, a matching cursor and a limit from 1 to 100.",
      `${command} letters list --help`
    );
  }
  return { folder, limit, offset };
};

const validLetterId = (id: string, recovery: string): void => {
  if (!identifier(id)) {
    throw usage("Use one letter ID from a list.", recovery);
  }
};

const registerReads = (
  letters: Command,
  context: Context,
  emit: Emit
): void => {
  letters
    .command("list")
    .description("List metadata from the local copy or the portal")
    .option("--live", "Read the portal")
    .option("--folder <folder>", "received or sent, default received")
    .option("--cursor <cursor>", "Continue with the previous nextCursor")
    .option("--limit <count>", "Page size, up to 100", "50")
    .action(async (options: ListOptions) => {
      const { folder, offset, limit } = paging(options);
      const { directory, mailbox } = context();
      if (options.live === true) {
        const { client } = await mailbox(listCommand);
        emit(await client.list(folder, offset, limit));
      } else {
        emit(localList(directory, folder, offset, limit));
      }
    });
  letters
    .command("get")
    .description("Read a letter from the local copy or the portal")
    .argument("<id>", "Letter ID from letters list")
    .option("--live", "Read the portal")
    .action(async (id: string, { live }: { live?: boolean }) => {
      validLetterId(id, getCommand);
      const { directory, mailbox } = context();
      if (live === true) {
        const { client } = await mailbox(getCommand);
        emit(await client.get(await client.readable(id)));
      } else {
        emit(await localGet(directory, id));
      }
    });
  letters
    .command("search")
    .description("Search local metadata and saved text")
    .argument("<query>", "Text to find")
    .option("--limit <count>", "Max results, up to 100", "50")
    .action(async (query: string, { limit }: { limit: string }) => {
      const count = decimal(limit);
      if (
        query.trim().length === 0 ||
        !Number.isSafeInteger(count) ||
        count < 1 ||
        count > pageSize
      ) {
        throw usage(
          "Supply search text and a limit from 1 to 100.",
          `${command} letters search --help`
        );
      }
      emit(await localSearch(context().directory, query, count));
    });
  letters
    .command("export")
    .description("Export a local snapshot with a missing-parts report")
    .requiredOption("--to <folder>", "New private output folder")
    .option("--format <format>", "markdown or json", "markdown")
    .action(async ({ to, format }: { to: string; format: string }) => {
      if (format !== "json" && format !== "markdown") {
        throw usage(
          "Choose markdown or json.",
          `${command} letters export --help`
        );
      }
      emit(await archiveExport(context().directory, to, format));
    });
};

export const registerLetters = (
  program: Command,
  context: Context,
  emit: Emit
): void => {
  const letters = program
    .command("letters")
    .description("Read the local copy or use the live portal");
  registerReads(letters, context, emit);
  letters
    .command("download")
    .description("Save live attachments, proofs and ZIP to a new folder")
    .argument("<id>", "Letter ID from letters list")
    .requiredOption("--to <folder>", "New private output folder")
    .action(async (id: string, { to }: { to: string }) => {
      validLetterId(id, downloadCommand);
      const { client } = await context().mailbox(downloadCommand);
      emit(await download(client, id, to));
    });
  letters
    .command("open")
    .description("Open one live letter with the owner's explicit approval")
    .argument("<id>", "Letter ID from letters list --live")
    .option("--user-confirmed", "The owner approved opening this exact letter")
    .action(
      async (id: string, { userConfirmed }: { userConfirmed?: boolean }) => {
        validLetterId(id, openCommand);
        if (userConfirmed !== true) {
          throw new CliError(
            "CONFIRMATION_REQUIRED",
            "Opening requires the owner's confirmation.",
            openCommand,
            2
          );
        }
        const { directory, mailbox } = context();
        const { address, client } = await mailbox(openCommand);
        emit(await openLetter(directory, address, id, userConfirmed, client));
      }
    );
};
