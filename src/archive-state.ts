import { existsSync } from "node:fs";
import path from "node:path";

import type { ArchiveDb } from "./archive-db.ts";
import type { ArchivedLetter, ArchivedPart, Letter } from "./archive-types.ts";
import type { FolderReport } from "./mailbox-lists.ts";

const tracked = ["opened", "status", "type"] as const;
const warningDays = 2;

export const isWaiting = (letter: Letter): boolean =>
  letter.folder === "received" && letter.opened !== true;

const appendChanges = (
  db: ArchiveDb,
  letter: Letter,
  old: Letter | undefined
): void => {
  const { id } = letter;
  const at = Date.now();
  if (old) {
    for (const field of tracked) {
      const before = old[field] ?? null;
      const after = letter[field] ?? null;
      if (before !== after) {
        db.event(`state_changed:${id}:${field}:${String(after)}`, {
          after,
          at,
          before,
          field,
          id,
          type: "state_changed",
        });
      }
    }
  } else {
    db.event(`new_letter:${id}`, { at, id, type: "new_letter" });
  }
  const days = letter.daysToReceive;
  if (
    isWaiting(letter) &&
    days !== undefined &&
    days >= 0 &&
    days <= warningDays
  ) {
    db.event(`deemed_delivered_soon:${id}:${warningDays}`, {
      at,
      daysToReceive: days,
      id,
      type: "deemed_delivered_soon",
    });
  }
};

export const noteLetter = (
  db: ArchiveDb,
  observed: Letter,
  folders: string[]
): ArchivedLetter =>
  db.atomic(() => {
    const previous = db.letter(observed.id);
    // Keep an earlier positive opening when the portal list lags behind the read.
    const letter =
      previous?.letter.folder === "received" &&
      previous.letter.opened === true &&
      observed.folder === "received" &&
      observed.originKnown !== false &&
      observed.opened !== true
        ? { ...observed, opened: true }
        : observed;
    const row: ArchivedLetter = {
      attachmentList: previous?.attachmentList ?? "pending",
      folders: [...new Set(folders)].toSorted(),
      letter,
      proofCheckedAt: previous?.proofCheckedAt ?? null,
      proofList: previous?.proofList ?? "pending",
    };
    db.putLetter(row);
    if (db.setting("complete")) {
      appendChanges(db, letter, previous?.letter);
    }
    return row;
  });

export const noteProof = (
  db: ArchiveDb,
  id: string,
  part: ArchivedPart
): void => {
  db.putPart(id, part);
  if (db.setting("complete")) {
    db.event(`new_proof:${part.id}`, {
      at: Date.now(),
      id,
      proofId: part.id,
      type: "new_proof",
    });
  }
};

export const finishBaseline = (
  db: ArchiveDb,
  folders: FolderReport[]
): void => {
  db.atomic(() => {
    const { lastComplete, letters } = db.snapshot();
    const at = Date.now();
    if (!lastComplete) {
      const unopened = letters.map((row) => row.letter).filter(isWaiting);
      db.event("baseline", {
        at,
        totals: { archived: letters.length, folders },
        type: "baseline",
        unopened,
      });
    }
    db.putSetting("complete", { at, folders });
  });
};

export const hasPartFile = (directory: string, part: ArchivedPart): boolean =>
  part.file !== undefined && existsSync(path.join(directory, part.file));

export const cachedPart = (directory: string, part: ArchivedPart): boolean =>
  (part.status === "ok" || part.status === "unverified") &&
  hasPartFile(directory, part);

export const storedPart = (directory: string, part: ArchivedPart): boolean =>
  part.status === "ok" && hasPartFile(directory, part);

export const completeLetter = (
  row: ArchivedLetter,
  parts: ArchivedPart[],
  directory: string,
  accepted = storedPart
): boolean =>
  row.attachmentList === "ok" &&
  parts.some((part) => part.kind === "text" && accepted(directory, part)) &&
  parts
    .filter((part) => part.kind === "attachment")
    .every((part) => accepted(directory, part));

export const partProblems = (
  row: ArchivedLetter,
  parts: ArchivedPart[],
  directory: string
) => ({
  attachmentList: row.attachmentList === "failed",
  id: row.letter.id,
  parts: parts
    .filter((part) => !storedPart(directory, part))
    .map((part) => ({
      id: part.id,
      kind: part.kind,
      status: part.status === "ok" ? "missing" : part.status,
    })),
  proofList: row.proofList === "failed",
});
