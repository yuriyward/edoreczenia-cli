import { CliError } from "./errors.ts";
import { privateDatabase } from "./session-store.ts";

export const processLock = (
  directory: string,
  filename: string,
  recovery: string
): (() => void) => {
  const db = privateDatabase(directory, filename);
  if (!db) {
    throw new Error("Could not open the process lock.");
  }
  try {
    db.run("PRAGMA busy_timeout = 0");
    db.run("BEGIN IMMEDIATE");
  } catch (error) {
    db.close();
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "SQLITE_BUSY"
    ) {
      throw new CliError(
        "ALREADY_RUNNING",
        "Another command holds the lock for this operation.",
        recovery
      );
    }
    throw error;
  }
  // The uncommitted transaction has no data. The OS releases it on process death.
  return () => {
    db.close();
  };
};
