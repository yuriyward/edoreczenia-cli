import { ArchiveDb, archiveLock } from "./archive-db.ts";
import { copyContent } from "./archive-parts.ts";
import { noteLetter, storedPart } from "./archive-state.ts";
import type { OpeningAttempt } from "./archive-types.ts";
import { CliError, openCommand } from "./errors.ts";
import type { MailboxClient } from "./mailbox.ts";

const unclear = async (
  db: ArchiveDb,
  client: MailboxClient,
  id: string,
  at: number,
  outcome: "not_sent" | "preparing" | "unknown"
) => {
  let result: OpeningAttempt["result"] = outcome;
  if (outcome === "unknown") {
    const observed = await client.inventory().catch(() => null);
    const opened = observed?.entries.find(
      (entry) =>
        entry.letter.id === id &&
        entry.letter.folder === "received" &&
        entry.letter.opened === true
    );
    if (opened) {
      noteLetter(db, opened.letter, opened.folders);
      result = "opened";
    }
  }
  db.atomic(() => {
    db.putAttempt(id, { at, result });
  });
  return { complete: false, id, result, saved: false };
};

const openAndSave = async (
  db: ArchiveDb,
  client: MailboxClient,
  id: string,
  confirmed: boolean
) => {
  const prior = db.attempt(id);
  const { explicit, letter, readable, folders } = await client.opening(
    id,
    confirmed
  );
  const row = noteLetter(db, letter, folders);
  const at = Date.now();
  if (explicit) {
    db.atomic(() => {
      db.putAttempt(id, { at, result: "attempted" });
    });
  }
  let full: Awaited<ReturnType<MailboxClient["get"]>>;
  try {
    full = await client.get(readable, openCommand);
  } catch (error) {
    if (!explicit) {
      throw error;
    }
    const portalPreparing =
      error instanceof CliError && error.code === "LETTER_PREPARING";
    const otherResult = portalPreparing ? "preparing" : "unknown";
    return {
      ...(await unclear(
        db,
        client,
        id,
        at,
        error instanceof CliError && error.code === "OPENING_NOT_SENT"
          ? "not_sent"
          : otherResult
      )),
      previousAttempt: prior,
    };
  }
  const stored = explicit
    ? noteLetter(db, { ...row.letter, opened: true }, folders)
    : row;
  const complete = await copyContent(
    db,
    client,
    readable,
    stored,
    undefined,
    full
  );
  if (explicit) {
    db.atomic(() => {
      db.putAttempt(id, { at, result: "opened" });
    });
  }
  return {
    complete,
    id,
    previousAttempt: prior,
    result: "opened",
    saved: db
      .parts(id)
      .some((part) => part.kind === "text" && storedPart(db.folder(id), part)),
  };
};

export const openLetter = async (
  directory: string,
  address: string,
  id: string,
  confirmed: boolean,
  client: MailboxClient
) => {
  const release = archiveLock(directory, openCommand);
  try {
    const db = new ArchiveDb(directory, true);
    try {
      db.bind(address);
      return await openAndSave(db, client, id, confirmed);
    } finally {
      db.close();
    }
  } finally {
    release();
  }
};
