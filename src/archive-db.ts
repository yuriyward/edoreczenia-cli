import type { Database } from "bun:sqlite";
import { Database as SQLite } from "bun:sqlite";
import { createHash } from "node:crypto";
import path from "node:path";

import type {
  ArchivedLetter,
  ArchivedPart,
  ArchiveSnapshot,
  ChangeData,
  CompleteSync,
  OpeningAttempt,
} from "./archive-types.ts";
import { CliError, command } from "./errors.ts";
import { processLock } from "./process-lock.ts";
import { privateDatabase } from "./session-store.ts";

interface ValueRow {
  value: string;
}
interface PartRow extends ValueRow {
  id: string;
}
interface ChangeRow extends ValueRow {
  seq: number;
}

const schema = `
  CREATE TABLE IF NOT EXISTS letters (id TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS parts (
    id TEXT NOT NULL,
    kind TEXT NOT NULL,
    part TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (id, kind, part)
  );
  CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    event_key TEXT NOT NULL UNIQUE,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- The table determines the trusted persisted shape.
const unbox = <T>(row: ValueRow): T =>
  // SAFETY: Each private table is written only through the typed methods below.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  JSON.parse(row.value) as T;

export const archiveLock = (
  directory: string,
  recovery: string
): (() => void) => processLock(directory, "mailbox.lock", recovery);

export class ArchiveDb {
  readonly #db: Database;
  readonly #directory: string;

  constructor(directory: string, writable = false) {
    this.#directory = directory;
    const db = privateDatabase(directory, "mailbox.db", !writable);
    this.#db = db ?? new SQLite(":memory:");
    if (writable || db === null) {
      this.#db.run("PRAGMA journal_mode = WAL");
      this.#db.run(schema);
    }
  }

  close(): void {
    this.#db.close();
  }

  atomic<T>(operation: () => T): T {
    return this.#db.transaction(operation).immediate();
  }

  folder(id: string): string {
    return path.join(
      this.#directory,
      "letters",
      createHash("sha256").update(id).digest("hex").slice(0, 24)
    );
  }

  bind(address: string): void {
    const owner = this.setting("mailbox");
    if (owner !== null && owner !== address) {
      throw new CliError(
        "ARCHIVE_MAILBOX_MISMATCH",
        "This state directory contains a different mailbox.",
        `${command} --state-dir <directory> auth import --cookies -`
      );
    }
    this.putSetting("mailbox", address);
  }

  setting(key: "mailbox"): string | null;
  setting(key: "complete"): CompleteSync | null;
  setting(key: "mailbox" | "complete"): string | CompleteSync | null {
    const row = this.#db
      .query<ValueRow, [string]>("SELECT value FROM settings WHERE key = ?")
      .get(key);
    return row ? unbox<string | CompleteSync>(row) : null;
  }

  putSetting(key: "mailbox" | "complete", value: string | CompleteSync): void {
    this.#db.run("INSERT OR REPLACE INTO settings VALUES (?, ?)", [
      key,
      JSON.stringify(value),
    ]);
  }

  letter(id: string): ArchivedLetter | null {
    const row = this.#db
      .query<ValueRow, [string]>("SELECT value FROM letters WHERE id = ?")
      .get(id);
    return row ? unbox<ArchivedLetter>(row) : null;
  }

  putLetter(letter: ArchivedLetter): void {
    this.#db.run("INSERT OR REPLACE INTO letters VALUES (?, ?)", [
      letter.letter.id,
      JSON.stringify(letter),
    ]);
  }

  parts(id: string): ArchivedPart[] {
    return this.#db
      .query<ValueRow, [string]>(
        "SELECT value FROM parts WHERE id = ? ORDER BY kind, part"
      )
      .all(id)
      .map((row) => unbox<ArchivedPart>(row));
  }

  putPart(id: string, part: ArchivedPart): void {
    this.#db.run("INSERT OR REPLACE INTO parts VALUES (?, ?, ?, ?)", [
      id,
      part.kind,
      part.id,
      JSON.stringify(part),
    ]);
  }

  event(key: string, data: ChangeData): void {
    this.#db.run(
      "INSERT OR IGNORE INTO events (event_key, value) VALUES (?, ?)",
      [key, JSON.stringify(data)]
    );
  }

  changes(after: number) {
    return this.#db
      .query<ChangeRow, [number]>(
        "SELECT seq, value FROM events WHERE seq > ? ORDER BY seq"
      )
      .all(after)
      .map((row) => ({ ...unbox<ChangeData>(row), seq: row.seq }));
  }

  lastSeq(): number {
    return (
      this.#db
        .query<{ seq: number }, []>(
          "SELECT COALESCE(MAX(seq), 0) AS seq FROM events"
        )
        .get()?.seq ?? 0
    );
  }

  attempt(id: string): OpeningAttempt | null {
    const row = this.#db
      .query<ValueRow, [string]>("SELECT value FROM attempts WHERE id = ?")
      .get(id);
    return row ? unbox<OpeningAttempt>(row) : null;
  }

  putAttempt(id: string, attempt: OpeningAttempt): void {
    this.#db.run("INSERT OR REPLACE INTO attempts VALUES (?, ?)", [
      id,
      JSON.stringify(attempt),
    ]);
  }

  snapshot(): ArchiveSnapshot {
    return this.#db.transaction(() => {
      const letters = this.#db
        .query<ValueRow, []>("SELECT value FROM letters ORDER BY id")
        .all()
        .map((row) => unbox<ArchivedLetter>(row));
      const parts = new Map<string, ArchivedPart[]>();
      for (const row of this.#db
        .query<PartRow, []>("SELECT id, value FROM parts ORDER BY kind, part")
        .all()) {
        const part = unbox<ArchivedPart>(row);
        const collection = parts.get(row.id);
        if (collection) {
          collection.push(part);
        } else {
          parts.set(row.id, [part]);
        }
      }
      return {
        lastComplete: this.setting("complete"),
        letters,
        parts,
      };
    })();
  }
}
