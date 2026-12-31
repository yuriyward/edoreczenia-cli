import { Database, SQLiteError } from "bun:sqlite";
import { closeSync, constants, lstatSync, mkdirSync, openSync } from "node:fs";
import path from "node:path";

import type { Cookie } from "./cookies.ts";
import { CliError, statusCommand } from "./errors.ts";
import type { Mailbox } from "./mailbox-gate.ts";
import type { Tokens } from "./oauth-tokens.ts";

export interface Session {
  cookies: Cookie[];
  tokens: Tokens;
  mailbox: Mailbox;
  signedInAt: number;
  endsAt: number;
  lastRenewalAt: number | null;
  hasCompanyMailbox: boolean;
}

export type EndReason = "expired" | "refused" | "logout";

interface Row {
  generation: number;
  data: string | null;
  ended: EndReason | null;
}

interface Snapshot {
  generation: number;
  session: Session | null;
  ended: EndReason | null;
}

const empty: Snapshot = { ended: null, generation: 0, session: null };

const existsSecurely = (filePath: string, directory: boolean): boolean => {
  const stat = lstatSync(filePath, { throwIfNoEntry: false });
  if (!stat) {
    return false;
  }
  if (
    !(directory ? stat.isDirectory() : stat.isFile()) ||
    // oxlint-disable-next-line no-bitwise -- Unix permission bits.
    (stat.mode & 0o077) !== 0 ||
    (process.getuid && stat.uid !== process.getuid())
  ) {
    throw new CliError(
      "STATE_PERMISSIONS",
      "Use an owner-only state directory (0700) and database (0600).",
      statusCommand
    );
  }
  return true;
};

export const privateDatabase = (
  directory: string,
  name: string,
  readonly = false
): Database | null => {
  const filename = path.join(directory, name);
  if (readonly) {
    if (!existsSecurely(directory, true) || !existsSecurely(filename, false)) {
      return null;
    }
    const reader = new Database(filename, { readonly: true });
    // WAL readers can race a last writer closing and checkpointing its connection.
    reader.run("PRAGMA busy_timeout = 1000");
    return reader;
  }
  mkdirSync(directory, { mode: 0o700, recursive: true });
  existsSecurely(directory, true);
  if (!existsSecurely(filename, false)) {
    closeSync(
      openSync(
        filename,
        // oxlint-disable-next-line no-bitwise -- Create a private SQLite file and reject symlinks.
        constants.O_CREAT | constants.O_NOFOLLOW | constants.O_RDWR,
        0o600
      )
    );
  }
  return new Database(filename);
};

const readStoredSession = (data: string): Session =>
  // SAFETY: Only this store writes the JSON column, from the typed Session above.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  JSON.parse(data) as Session;

const read = (db: Database): Snapshot => {
  const row = db
    .query<Row, []>(
      "SELECT generation, data, ended FROM session WHERE singleton = 1"
    )
    .get();
  return row
    ? {
        ended: row.ended,
        generation: row.generation,
        session: row.data === null ? null : readStoredSession(row.data),
      }
    : empty;
};

const begin = async (db: Database, signal?: AbortSignal): Promise<void> => {
  const deadline = Date.now() + 40_000;
  for (;;) {
    signal?.throwIfAborted();
    try {
      db.run("PRAGMA journal_mode = WAL");
      db.run("BEGIN IMMEDIATE");
      return;
    } catch (error) {
      if (
        !(error instanceof SQLiteError) ||
        error.code?.startsWith("SQLITE_BUSY") !== true
      ) {
        throw error;
      }
      if (Date.now() >= deadline) {
        throw new CliError(
          "SESSION_BUSY",
          "A session operation is still in progress.",
          statusCommand
        );
      }
      // oxlint-disable-next-line no-await-in-loop -- Retry only after SQLite reports a busy lock.
      await Bun.sleep(50);
    }
  }
};

interface Update<T> {
  result: T;
  replacement?: Session | null;
  ended?: EndReason;
  newGeneration?: boolean;
}

export class SessionStore {
  readonly #directory: string;

  constructor(directory: string) {
    this.#directory = directory;
  }

  status(): Snapshot {
    const db = privateDatabase(this.#directory, "session.db", true);
    if (!db) {
      return empty;
    }
    try {
      const table = db
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE name = 'session'"
        )
        .get();
      return table === null ? empty : read(db);
    } finally {
      db.close();
    }
  }

  async change<T>(
    operation: (current: Snapshot) => Update<T> | Promise<Update<T>>,
    signal?: AbortSignal
  ): Promise<T> {
    const db = privateDatabase(this.#directory, "session.db");
    if (!db) {
      throw new Error("Session database could not be opened.");
    }
    try {
      db.run("PRAGMA busy_timeout = 0");
      db.run("PRAGMA secure_delete = ON");
      await begin(db, signal);
      signal?.throwIfAborted();
      db.run(`CREATE TABLE IF NOT EXISTS session (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        generation INTEGER NOT NULL,
        data TEXT,
        ended TEXT
      )`);
      db.run("INSERT OR IGNORE INTO session VALUES (1, 0, NULL, NULL)");
      const current = read(db);
      const update = await operation(current);
      signal?.throwIfAborted();
      if (update.replacement !== undefined) {
        const generation =
          current.generation + (update.newGeneration === true ? 1 : 0);
        const data = update.replacement
          ? JSON.stringify(update.replacement)
          : null;
        const change = db
          .query(
            "UPDATE session SET generation = ?, data = ?, ended = ? WHERE singleton = 1 AND generation = ?"
          )
          .run(generation, data, update.ended ?? null, current.generation);
        if (change.changes !== 1) {
          throw new CliError(
            "SESSION_CHANGED",
            "The saved session changed.",
            statusCommand
          );
        }
      }
      db.run("COMMIT");
      return update.result;
    } finally {
      db.close();
    }
  }
}
