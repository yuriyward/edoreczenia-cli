import { mkdir } from "node:fs/promises";
import path from "node:path";

import { CliError, downloadCommand } from "./errors.ts";
import type { Attachment, Proof } from "./letter-shapes.ts";
import type { Readable } from "./mailbox-gate.ts";
import type { MailboxClient } from "./mailbox.ts";
import { fetchPart } from "./part-transfer.ts";
import type { PartReceipt } from "./part-transfer.ts";
import {
  attachmentName,
  attachmentNames,
  comparePartIds,
  proofName,
  ReadableNames,
} from "./readable-names.ts";

export const newDestination = async (
  directory: string,
  recovery: string
): Promise<void> => {
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      throw new CliError(
        "OUTPUT_EXISTS",
        "Choose a new output folder.",
        recovery
      );
    }
    throw new CliError(
      "OUTPUT_UNAVAILABLE",
      "Use a new folder under an existing, writable parent.",
      recovery
    );
  }
};

type NamedPart = PartReceipt & { id: string; name: string };

const receiveAttachments = async (
  client: MailboxClient,
  readable: Readable,
  directory: string,
  attachments: Attachment[]
) => {
  const names = attachmentNames();
  const parts: NamedPart[] = [];
  for (const attachment of attachments.toSorted((left, right) =>
    comparePartIds(left.id, right.id)
  )) {
    // oxlint-disable-next-line no-await-in-loop -- Keep transfers sequential to bound concurrent I/O.
    const part = await fetchPart(
      async () => await client.attachment(readable, attachment.id),
      { attachment, kind: "attachment" },
      {
        directory,
        stem: attachmentName(
          names,
          attachment.name ?? attachment.id,
          attachment.contentType
        ),
      }
    );
    parts.push({
      ...part,
      id: attachment.id,
      name: attachment.name ?? attachment.id,
    });
  }
  return parts;
};

const receiveProofs = async (
  client: MailboxClient,
  readable: Readable,
  directory: string,
  proofs: Map<string, Proof>
) => {
  const parts: NamedPart[] = [];
  if (proofs.size === 0) {
    return parts;
  }
  const names = new ReadableNames();
  const proofDirectory = path.join(directory, "proofs");
  await mkdir(proofDirectory, { mode: 0o700 });
  for (const proof of [...proofs.values()].toSorted((left, right) =>
    comparePartIds(left.id, right.id)
  )) {
    const name = proof.type ?? proof.id;
    // oxlint-disable-next-line no-await-in-loop -- Keep transfers sequential to bound concurrent I/O.
    const part = await fetchPart(
      async () => await client.proof(readable, proof.id),
      { kind: "proof" },
      {
        directory: proofDirectory,
        outputName: (extension) => proofName(names, name, extension),
        stem: "proof",
      }
    );
    parts.push({
      ...part,
      file:
        part.file === undefined
          ? undefined
          : path.posix.join("proofs", part.file),
      id: proof.id,
      name,
    });
  }
  return parts;
};

export const download = async (
  client: MailboxClient,
  id: string,
  directory: string
) => {
  const readable = await client.readable(id);
  await newDestination(directory, downloadCommand);
  const letter = await client.get(readable, downloadCommand);
  const proofList = await client.proofList(readable).catch(() => null);
  const named = new Map(
    [...letter.proofs, ...(proofList ?? [])].map((proof) => [proof.id, proof])
  );
  const attachments = await receiveAttachments(
    client,
    readable,
    directory,
    letter.attachments ?? []
  );
  const proofs = await receiveProofs(client, readable, directory, named);
  const zip = await fetchPart(
    async () => await client.zip(readable),
    { kind: "zip" },
    { directory, stem: "letter" }
  );
  const complete =
    letter.attachments !== null &&
    proofList !== null &&
    [...attachments, ...proofs].every((part) => part.status === "ok");
  return {
    attachmentList: letter.attachments === null ? "failed" : "ok",
    attachments,
    complete,
    directory: path.normalize(directory),
    next: complete && zip.status !== "failed" ? undefined : downloadCommand,
    proofList: proofList === null ? "failed" : "ok",
    proofs,
    zip: { ...zip, name: "letter.zip" },
  };
};
