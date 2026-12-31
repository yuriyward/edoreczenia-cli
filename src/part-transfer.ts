import { createHash } from "node:crypto";
import type { Hash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";

import { htmlContent, proofFormat, validZip } from "./file-validation.ts";
import type { Attachment } from "./letter-shapes.ts";

export type PartStatus =
  | "ok"
  | "pending"
  | "failed"
  | "missing"
  | "unverified"
  | "too_large";

export interface PartReceipt {
  status: PartStatus;
  file?: string;
  size: number | null;
  sha256: string | null;
}

type Check =
  | { kind: "attachment"; attachment: Attachment }
  | { kind: "proof" | "zip" | "text" };

interface Target {
  directory: string;
  stem: string;
  outputName?: (extension: string) => string;
  versioned?: boolean;
}

interface Measured {
  sha256: Hash;
  sha3?: Hash;
  size: number;
}

const maxFileSize = 512 * 1024 * 1024;

const incoming = async function* incoming(
  body: ReadableStream<Uint8Array>,
  measures: Measured
) {
  for await (const bytes of body) {
    measures.size += bytes.length;
    if (measures.size > maxFileSize) {
      throw new Error("Response exceeds the file limit.");
    }
    measures.sha256.update(bytes);
    measures.sha3?.update(bytes);
    yield bytes;
  }
};

const matchesLength = (response: Response, size: number): boolean => {
  const declared = response.headers.get("content-length");
  return (
    declared === null || (/^\d+$/u.test(declared) && Number(declared) === size)
  );
};

const attachmentStatus = (
  attachment: Attachment,
  size: number,
  digest: Buffer | undefined
): PartStatus => {
  if (attachment.size !== undefined && attachment.size !== size) {
    return "failed";
  }
  const { algorithm, hash } = attachment;
  if (
    hash === undefined ||
    algorithm?.toUpperCase() !== "SHA3-512" ||
    digest === undefined
  ) {
    return "unverified";
  }
  if (
    digest.toString("hex") !== hash.toLowerCase() &&
    digest.toString("base64") !== hash
  ) {
    return "failed";
  }
  return attachment.size === undefined ? "unverified" : "ok";
};

const inspect = async (temporary: string, check: Check, measures: Measured) => {
  if (check.kind === "attachment") {
    return {
      extension: "",
      status: attachmentStatus(
        check.attachment,
        measures.size,
        measures.sha3?.digest()
      ),
    };
  }
  if (check.kind === "text") {
    return { extension: ".txt", status: "ok" } as const;
  }
  if (check.kind === "zip") {
    return {
      extension: ".zip",
      status: (await validZip(temporary)) ? "ok" : "failed",
    } as const;
  }
  const format = await proofFormat(temporary, measures.size);
  return {
    extension: format ? `.${format}` : "",
    status: format ? "ok" : "failed",
  } as const;
};

const responseStatus = (response: Response, check: Check): PartStatus => {
  if (check.kind === "zip") {
    return response.status === 413 ? "too_large" : "failed";
  }
  return response.status === 404 || response.status === 410
    ? "missing"
    : "failed";
};

export const emptyPart = (status: PartStatus): PartReceipt => ({
  sha256: null,
  size: null,
  status,
});

export const transferPart = async (
  response: Response,
  check: Check,
  target: Target
): Promise<PartReceipt> => {
  const { body } = response;
  if (
    response.status !== 200 ||
    !body ||
    (check.kind === "proof" && htmlContent(response.headers))
  ) {
    await body?.cancel();
    return emptyPart(responseStatus(response, check));
  }
  const { directory, stem } = target;
  const temporary = path.join(directory, `.${stem}.partial`);
  const measures: Measured = {
    sha256: createHash("sha256"),
    sha3: check.kind === "attachment" ? createHash("sha3-512") : undefined,
    size: 0,
  };
  try {
    await rm(temporary, { force: true });
    await pipeline(
      incoming(body, measures),
      createWriteStream(temporary, { flags: "wx", mode: 0o600 })
    );
    const sha256 = measures.sha256.digest("hex");
    const { size } = measures;
    if (!matchesLength(response, size)) {
      return { sha256, size, status: "failed" };
    }
    const { extension, status } = await inspect(temporary, check, measures);
    if (status !== "ok" && status !== "unverified") {
      return { sha256, size, status };
    }
    // Archive files already referenced by a reader stay available throughout a refresh.
    const variant = target.versioned === true ? `-${sha256}` : "";
    const file =
      target.outputName?.(extension) ?? `${stem}${variant}${extension}`;
    await rename(temporary, path.join(directory, file));
    return { file, sha256, size, status };
  } catch {
    return emptyPart("failed");
  } finally {
    await rm(temporary, { force: true }).catch(() => null);
  }
};

export const fetchPart = async (
  receive: () => Promise<Response>,
  check: Check,
  target: Target
): Promise<PartReceipt> => {
  try {
    return await transferPart(await receive(), check, target);
  } catch {
    return emptyPart("failed");
  }
};
