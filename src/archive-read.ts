import path from "node:path";

import { ArchiveDb } from "./archive-db.ts";
import { completeLetter, hasPartFile, storedPart } from "./archive-state.ts";
import type {
  ArchivedLetter,
  ArchivedPart,
  ArchiveSnapshot,
  Letter,
} from "./archive-types.ts";
import { CliError, syncCommand } from "./errors.ts";
import type { Folder } from "./protocol.ts";

export const freshness = ({ lastComplete }: ArchiveSnapshot) => ({
  ageSeconds: lastComplete
    ? Math.max(0, Math.floor((Date.now() - lastComplete.at) / 1000))
    : null,
  lastComplete,
});

export const readSnapshot = (directory: string): ArchiveSnapshot => {
  const db = new ArchiveDb(directory);
  try {
    return db.snapshot();
  } finally {
    db.close();
  }
};

export const letterDate = (letter: Letter): string | undefined =>
  letter.receiptDate ??
  letter.submissionDate ??
  letter.eventDate ??
  letter.timestamp;

const dateOrder = (letter: Letter): number => {
  const date = Date.parse(letterDate(letter) ?? "");
  return Number.isFinite(date) ? date : -Infinity;
};

export const ordered = (snapshot: ArchiveSnapshot): ArchivedLetter[] =>
  snapshot.letters.toSorted(
    ({ letter: first }, { letter: second }) =>
      dateOrder(second) - dateOrder(first) || first.id.localeCompare(second.id)
  );

export const localList = (
  directory: string,
  folder: Folder,
  offset: number,
  limit: number
) => {
  const snapshot = readSnapshot(directory);
  const matches = ordered(snapshot).filter(
    (row) => row.letter.folder === folder
  );
  const end = offset + limit;
  return {
    ...freshness(snapshot),
    folder,
    lastPage: end >= matches.length,
    letters: matches
      .slice(offset, end)
      .map(({ folders, letter }) => ({ ...letter, folders })),
    nextCursor: end < matches.length ? `${folder}:${end}` : null,
    total: matches.length,
  };
};

export const textPart = async (
  directory: string,
  parts: ArchivedPart[]
): Promise<string | null> => {
  const part = parts.find((item) => item.kind === "text");
  if (part?.file === undefined || !storedPart(directory, part)) {
    return null;
  }
  return await Bun.file(path.join(directory, part.file))
    .text()
    .catch(() => null);
};

export const localGet = async (directory: string, id: string) => {
  const db = new ArchiveDb(directory);
  try {
    const snapshot = db.snapshot();
    const row = snapshot.letters.find((entry) => entry.letter.id === id);
    if (!row) {
      throw new CliError(
        "LETTER_NOT_ARCHIVED",
        "The letter is absent from the local copy.",
        syncCommand
      );
    }
    const parts = snapshot.parts.get(id) ?? [];
    const folder = db.folder(id);
    const textBody = await textPart(folder, parts);
    return {
      ...freshness(snapshot),
      ...row,
      complete: textBody !== null && completeLetter(row, parts, folder),
      parts: parts.map((part) => ({
        ...part,
        file:
          part.file !== undefined && hasPartFile(folder, part)
            ? path.resolve(folder, part.file)
            : undefined,
      })),
      textBody,
    };
  } finally {
    db.close();
  }
};

export const localSearch = async (
  directory: string,
  query: string,
  limit: number
) => {
  const db = new ArchiveDb(directory);
  try {
    const snapshot = db.snapshot();
    const needle = query.toLowerCase();
    const letters = [];
    for (const { letter } of ordered(snapshot)) {
      const parts = snapshot.parts.get(letter.id) ?? [];
      // oxlint-disable-next-line no-await-in-loop -- Scan letter text on disk without loading the entire archive.
      const text = await textPart(db.folder(letter.id), parts);
      const fields = [
        letter.id,
        letter.caseId,
        letter.subject,
        letter.from.name,
        letter.from.address,
        text,
        ...letter.to.flatMap((recipient) => [
          recipient.name,
          recipient.address,
        ]),
        ...parts.map((part) => part.name),
      ];
      if (
        fields.some((value) => value?.toLowerCase().includes(needle) === true)
      ) {
        letters.push(letter);
        if (letters.length >= limit) {
          break;
        }
      }
    }
    return { ...freshness(snapshot), letters };
  } finally {
    db.close();
  }
};
