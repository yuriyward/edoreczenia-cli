import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";

import type { ArchiveDb } from "./archive-db.ts";
import {
  finishProofDates,
  rememberProofs,
  shouldListProofs,
} from "./archive-proof-metadata.ts";
import { cachedPart, completeLetter } from "./archive-state.ts";
import type {
  ArchivedLetter,
  ArchivedPart,
  PartKind,
} from "./archive-types.ts";
import { syncCommand } from "./errors.ts";
import type { Attachment, Proof } from "./letter-shapes.ts";
import type { Readable } from "./mailbox-gate.ts";
import type { MailboxClient } from "./mailbox.ts";
import { emptyPart, fetchPart } from "./part-transfer.ts";
import type { PartReceipt } from "./part-transfer.ts";

export type ArchiveCheckpoint = (
  stage: "before_file" | "after_file" | "between_letters",
  id: string
) => Promise<void>;
type FullLetter = Awaited<ReturnType<MailboxClient["get"]>>;

const pendingPart = (
  id: string,
  kind: PartKind,
  name: string,
  source?: string
): ArchivedPart => ({
  ...emptyPart("pending"),
  id,
  kind,
  name,
  source,
});

const key = (part: ArchivedPart): string => `${part.kind}:${part.id}`;

const signature = ({ algorithm, hash, size }: Attachment): string =>
  JSON.stringify([algorithm, hash, size]);

const declareContent = (
  db: ArchiveDb,
  row: ArchivedLetter,
  full: FullLetter
): ArchivedLetter =>
  db.atomic(() => {
    const { id } = row.letter;
    const updated: ArchivedLetter = {
      ...row,
      attachmentList: full.attachments === null ? "failed" : "ok",
    };
    const previous = new Map(db.parts(id).map((part) => [key(part), part]));
    if (!previous.has("text:body")) {
      db.putPart(id, pendingPart("body", "text", "body.txt"));
    }
    for (const attachment of full.attachments ?? []) {
      const expected = signature(attachment);
      const old = previous.get(`attachment:${attachment.id}`);
      if (old?.source !== expected) {
        db.putPart(id, {
          ...pendingPart(
            attachment.id,
            "attachment",
            attachment.name ?? attachment.id,
            expected
          ),
          contentType: attachment.contentType,
        });
      }
    }
    rememberProofs(db, id, full.proofs);
    db.putLetter(updated);
    return updated;
  });

const refreshProofs = async (
  db: ArchiveDb,
  client: MailboxClient,
  readable: Readable,
  row: ArchivedLetter,
  full: FullLetter | undefined
): Promise<Proof[]> => {
  const { id } = row.letter;
  if (!shouldListProofs(row, db.parts(id), db.folder(id))) {
    return full?.proofs ?? [];
  }
  const listed = await client.proofList(readable).catch(() => null);
  const known = new Map(
    [...(full?.proofs ?? []), ...(listed ?? [])].map((proof) => [
      proof.id,
      proof,
    ])
  );
  db.atomic(() => {
    rememberProofs(db, id, [...known.values()]);
    if (listed !== null) {
      finishProofDates(db, id);
    }
    db.putLetter({
      ...row,
      proofCheckedAt: listed === null ? row.proofCheckedAt : Date.now(),
      proofList: listed === null ? "failed" : "ok",
    });
  });
  return [...known.values()];
};

const fileStem = (part: ArchivedPart): string => {
  const name =
    part.id.length <= 150
      ? part.id
      : createHash("sha256").update(part.id).digest("hex");
  return `${part.kind}-${name}`;
};

const saveIfNeeded = async (
  db: ArchiveDb,
  letterId: string,
  previous: ArchivedPart,
  receive: (stem: string) => Promise<PartReceipt>,
  checkpoint?: ArchiveCheckpoint
): Promise<void> => {
  if (cachedPart(db.folder(letterId), previous)) {
    return;
  }
  await checkpoint?.("before_file", letterId);
  const part = await receive(fileStem(previous));
  if (part.file !== undefined) {
    await checkpoint?.("after_file", letterId);
  }
  db.atomic(() => {
    db.putPart(letterId, { ...previous, ...part });
  });
};

const saveContent = async (
  db: ArchiveDb,
  client: MailboxClient,
  readable: Readable,
  full: FullLetter,
  checkpoint?: ArchiveCheckpoint
): Promise<void> => {
  const { id } = readable;
  const directory = db.folder(id);
  const previous = new Map(db.parts(id).map((part) => [key(part), part]));
  const text =
    previous.get("text:body") ?? pendingPart("body", "text", "body.txt");
  await saveIfNeeded(
    db,
    id,
    text,
    async (stem) =>
      await fetchPart(
        async () => await Promise.resolve(new Response(full.textBody)),
        { kind: "text" },
        { directory, stem, versioned: true }
      ),
    checkpoint
  );
  for (const attachment of full.attachments ?? []) {
    const part = previous.get(`attachment:${attachment.id}`);
    if (part) {
      // oxlint-disable-next-line no-await-in-loop -- Publish each file before updating its part row.
      await saveIfNeeded(
        db,
        id,
        part,
        async (stem) =>
          await fetchPart(
            async () => await client.attachment(readable, attachment.id),
            { attachment, kind: "attachment" },
            { directory, stem, versioned: true }
          ),
        checkpoint
      );
    }
  }
};

const saveProofs = async (
  db: ArchiveDb,
  client: MailboxClient,
  readable: Readable,
  proofs: Proof[],
  checkpoint?: ArchiveCheckpoint
): Promise<void> => {
  const { id } = readable;
  const directory = db.folder(id);
  const previous = new Map(db.parts(id).map((part) => [key(part), part]));
  for (const proof of proofs) {
    const part = previous.get(`proof:${proof.id}`);
    if (part) {
      // oxlint-disable-next-line no-await-in-loop -- Publish each file before updating its part row.
      await saveIfNeeded(
        db,
        id,
        part,
        async (stem) =>
          await fetchPart(
            async () => await client.proof(readable, proof.id),
            { kind: "proof" },
            { directory, stem, versioned: true }
          ),
        checkpoint
      );
    }
  }
};

export const copyContent = async (
  db: ArchiveDb,
  client: MailboxClient,
  readable: Readable,
  row: ArchivedLetter,
  checkpoint?: ArchiveCheckpoint,
  opened?: FullLetter
): Promise<boolean> => {
  const { id } = row.letter;
  const directory = db.folder(id);
  let current = row;
  let full = opened;
  if (
    full === undefined &&
    !completeLetter(row, db.parts(id), directory, cachedPart)
  ) {
    full =
      (await client.get(readable, syncCommand).catch(() => null)) ?? undefined;
    if (!full) {
      db.atomic(() => {
        db.putLetter({ ...row, attachmentList: "failed" });
      });
      return false;
    }
  }
  await mkdir(directory, { mode: 0o700, recursive: true });
  if (full) {
    current = declareContent(db, row, full);
    await saveContent(db, client, readable, full, checkpoint);
  }
  const proofs = await refreshProofs(db, client, readable, current, full);
  await saveProofs(db, client, readable, proofs, checkpoint);
  const saved = db.letter(id) ?? current;
  const parts = db.parts(id);
  return completeLetter(saved, parts, directory);
};
