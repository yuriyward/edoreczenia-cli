import { createHash } from "node:crypto";

import type { Letter } from "./archive-types.ts";

const maxNameBytes = 140;
const reservedDevice = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu;
const attachmentExtension = /\.[\p{L}\p{N}_-]{1,14}$/u;
const mediaExtensions = new Map([
  ["application/pdf", ".pdf"],
  ["application/xml", ".xml"],
  ["application/zip", ".zip"],
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
  ["text/plain", ".txt"],
  ["text/xml", ".xml"],
]);

const trimName = (value: string): string =>
  value.replaceAll(/^[.\s]+|[.\s]+$/gu, "");

const safeName = (value: string): string => {
  const cleaned = trimName(
    value
      .normalize("NFC")
      .replaceAll(/[\p{Cc}\p{Cf}<>:"/\\|?*]/gu, " ")
      .replaceAll(/\s+/gu, " ")
  );
  return reservedDevice.test(cleaned) ? `_${cleaned}` : cleaned;
};

const fitName = (value: string, limit: number): string => {
  let name = "";
  let size = 0;
  for (const character of value) {
    size += Buffer.byteLength(character);
    if (size > limit) {
      break;
    }
    name += character;
  }
  return trimName(name);
};

export class ReadableNames {
  readonly #used: Set<string>;

  constructor(reserved: string[] = []) {
    this.#used = new Set(reserved.map((name) => name.toLowerCase()));
  }

  take(stem: string, extension = ""): string {
    for (let number = 1; ; number += 1) {
      const suffix = number === 1 ? "" : ` (${number})`;
      const base = fitName(
        stem,
        maxNameBytes - Buffer.byteLength(suffix + extension)
      );
      const name = `${base}${suffix}${extension}`;
      const key = name.toLowerCase();
      if (!this.#used.has(key)) {
        this.#used.add(key);
        return name;
      }
    }
  }
}

export const attachmentNames = (): ReadableNames =>
  new ReadableNames(["body.txt", "letter.md", "letter.zip", "proofs"]);

export const attachmentName = (
  names: ReadableNames,
  original: string | undefined,
  contentType?: string
): string => {
  const leaf = safeName(original?.split(/[/\\]/u).at(-1) ?? "") || "attachment";
  const extension = attachmentExtension.exec(leaf)?.[0];
  const stem =
    extension === undefined ? leaf : leaf.slice(0, -extension.length);
  const mediaType = contentType?.split(";", 1)[0].trim().toLowerCase() ?? "";
  return names.take(
    stem,
    extension ?? mediaExtensions.get(mediaType) ?? ".bin"
  );
};

export const proofName = (
  names: ReadableNames,
  type: string,
  extension: string
): string => names.take(safeName(type) || "proof", extension);

export const comparePartIds = (left: string, right: string): number => {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
};

export const letterFolder = (
  names: ReadableNames,
  letter: Letter,
  date: string | undefined
): string => {
  const day = date?.slice(0, 10) ?? "Undated";
  const sender =
    fitName(safeName(letter.from.name ?? letter.from.address ?? ""), 42) ||
    "Unknown sender";
  const subject = safeName(letter.subject ?? "") || "No subject";
  const suffix = createHash("sha256")
    .update(letter.id)
    .digest("hex")
    .slice(0, 8);
  const prefix = `${day} ${sender} - `;
  const tail = ` [${suffix}]`;
  return names.take(
    prefix + fitName(subject, 128 - Buffer.byteLength(prefix + tail)) + tail
  );
};
