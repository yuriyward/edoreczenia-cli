import { ArchiveDb, archiveLock } from "./archive-db.ts";
import { copyContent } from "./archive-parts.ts";
import type { ArchiveCheckpoint } from "./archive-parts.ts";
import {
  finishBaseline,
  isWaiting,
  noteLetter,
  partProblems,
} from "./archive-state.ts";
import { syncCommand } from "./errors.ts";
import type { MailboxClient } from "./mailbox.ts";

export const sync = async (
  directory: string,
  address: string,
  client: MailboxClient,
  progress: (message: string) => void,
  checkpoint?: ArchiveCheckpoint
) => {
  const release = archiveLock(directory, syncCommand);
  try {
    const db = new ArchiveDb(directory, true);
    try {
      db.bind(address);
      const after = db.lastSeq();
      const inventory = await client.inventory();
      let done = 0;
      // oxlint-disable no-await-in-loop -- Bound I/O and commit each letter and part before advancing.
      for (const { folders, letter, readable } of inventory.entries) {
        const row = noteLetter(db, letter, folders);
        if (readable) {
          await copyContent(db, client, readable, row, checkpoint);
        }
        done += 1;
        progress(`Processed ${done} of ${inventory.entries.length} letters.`);
        await checkpoint?.("between_letters", letter.id);
      }
      // oxlint-enable no-await-in-loop
      const { folders } = inventory;
      const { complete } = inventory;
      if (complete && folders !== "unknown") {
        finishBaseline(db, folders);
      }
      const snapshot = db.snapshot();
      const partsFailed = snapshot.letters
        .map((row) => {
          const { id } = row.letter;
          return partProblems(row, snapshot.parts.get(id) ?? [], db.folder(id));
        })
        .filter(
          (entry) =>
            entry.attachmentList || entry.proofList || entry.parts.length > 0
        );
      return {
        changes: db.changes(after),
        complete,
        folders,
        lastComplete: snapshot.lastComplete,
        partsFailed,
        totals: {
          archived: snapshot.letters.length,
          failed: partsFailed.length,
          seen: done,
        },
        unopened: snapshot.letters
          .map(({ letter }) => letter)
          .filter(isWaiting),
      };
    } finally {
      db.close();
    }
  } finally {
    release();
  }
};
