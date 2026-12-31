import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { ArchiveDb } from "./archive-db.ts";
import { indexMarkdown, letterMarkdown } from "./archive-export-markdown.ts";
import type { ExportedLetter } from "./archive-export-markdown.ts";
import { freshness, letterDate, ordered, textPart } from "./archive-read.ts";
import type { ArchivedLetter, ArchivedPart } from "./archive-types.ts";
import { newDestination } from "./download.ts";
import { command } from "./errors.ts";
import {
  attachmentName,
  attachmentNames,
  letterFolder,
  proofName,
  ReadableNames,
} from "./readable-names.ts";

export type ExportFormat = "markdown" | "json";
const exportCommand = `${command} letters export --to <new-folder>`;
const privateOutput = { flag: "wx", mode: 0o600 } as const;

const exportable = (part: ArchivedPart): boolean =>
  part.status === "ok" || part.status === "unverified";

const copyFiles = async (
  source: string,
  destination: string,
  directory: string,
  files: ArchivedPart[],
  format: ExportFormat
): Promise<ArchivedPart[]> => {
  const parts: ArchivedPart[] = [];
  const attachments = attachmentNames();
  const proofs = new ReadableNames();
  for (const part of files) {
    const name =
      part.kind === "attachment"
        ? attachmentName(attachments, part.name, part.contentType)
        : undefined;
    if (
      part.file === undefined ||
      !exportable(part) ||
      (part.kind === "text" && format === "markdown")
    ) {
      parts.push({ ...part, file: undefined });
      continue;
    }
    const proof = part.kind === "proof";
    const relative = proof
      ? path.posix.join(
          "proofs",
          proofName(
            proofs,
            part.proofType ?? part.name,
            path.extname(part.file)
          )
        )
      : (name ?? "body.txt");
    try {
      // oxlint-disable no-await-in-loop -- Publish each copy before adding it to the manifest.
      if (proof) {
        await mkdir(path.join(destination, "proofs"), {
          mode: 0o700,
          recursive: true,
        });
      }
      await copyFile(
        path.join(source, part.file),
        path.join(destination, relative)
      );
      // oxlint-enable no-await-in-loop
      parts.push({ ...part, file: path.posix.join(directory, relative) });
    } catch {
      parts.push({ ...part, file: undefined, status: "missing" });
    }
  }
  return parts;
};

const exportLetter = async (
  row: ArchivedLetter,
  parts: ArchivedPart[],
  source: string,
  root: string,
  directory: string,
  format: ExportFormat
): Promise<ExportedLetter> => {
  const destination = path.join(root, directory);
  await mkdir(destination, { mode: 0o700 });
  const copied = await copyFiles(source, destination, directory, parts, format);
  const text = await textPart(source, parts);
  const missing = {
    attachmentList: row.attachmentList !== "ok",
    content: text === null,
    parts: copied
      .filter((part) => part.status !== "ok")
      .map(({ id, kind, name, status }) => ({ id, kind, name, status })),
    proofList: row.proofList !== "ok",
  };
  const item: ExportedLetter = {
    ...row,
    directory,
    missing,
    parts: copied,
    text,
  };
  if (format === "markdown") {
    await writeFile(
      path.join(destination, "letter.md"),
      letterMarkdown(item),
      privateOutput
    );
  }
  return item;
};

const hasMissing = ({ missing }: ExportedLetter): boolean =>
  missing.content ||
  missing.attachmentList ||
  missing.proofList ||
  missing.parts.length > 0;

export const archiveExport = async (
  directory: string,
  destination: string,
  format: ExportFormat
) => {
  const db = new ArchiveDb(directory);
  try {
    const snapshot = db.snapshot();
    const info = freshness(snapshot);
    await newDestination(destination, exportCommand);
    const items: ExportedLetter[] = [];
    const folders = new ReadableNames();
    for (const row of ordered(snapshot)) {
      const { id } = row.letter;
      const name = letterFolder(folders, row.letter, letterDate(row.letter));
      // oxlint-disable no-await-in-loop -- Copy one letter's private files at a time.
      items.push(
        await exportLetter(
          row,
          snapshot.parts.get(id) ?? [],
          db.folder(id),
          destination,
          name,
          format
        )
      );
      // oxlint-enable no-await-in-loop
    }
    const complete = info.lastComplete !== null && !items.some(hasMissing);
    const file = format === "markdown" ? "index.md" : "mailbox.json";
    const body =
      format === "markdown"
        ? indexMarkdown(items, info.lastComplete)
        : `${JSON.stringify({ ...info, complete, letters: items }, null, 2)}\n`;
    await writeFile(path.join(destination, file), body, privateOutput);
    const missing = items
      .filter(hasMissing)
      .map((item) => ({ id: item.letter.id, ...item.missing }));
    return {
      ...info,
      complete,
      directory: destination,
      file,
      missing,
      total: items.length,
    };
  } finally {
    db.close();
  }
};
