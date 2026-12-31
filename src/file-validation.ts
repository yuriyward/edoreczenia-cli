import { createReadStream } from "node:fs";
import { crc32 } from "node:zlib";

import { SaxesParser } from "saxes";
import { openPromise } from "yauzl";

export const htmlContent = (headers: Headers): boolean => {
  const mediaType = headers
    .get("content-type")
    ?.split(";", 1)[0]
    .trim()
    .toLowerCase();
  return mediaType === "text/html" || mediaType === "application/xhtml+xml";
};

export const proofFormat = async (
  filename: string,
  size: number
): Promise<"pdf" | "xml" | undefined> => {
  const file = Bun.file(filename);
  if ((await file.slice(0, 5).text()) === "%PDF-") {
    const tail = await file.slice(Math.max(0, size - 1024)).text();
    return tail.trimEnd().endsWith("%%EOF") ? "pdf" : undefined;
  }
  const bom = Buffer.from(await file.slice(0, 2).arrayBuffer()).toString("hex");
  const utf16 = bom === "fffe" ? "utf-16le" : "utf-16be";
  const encoding = bom === "fffe" || bom === "feff" ? utf16 : "utf-8";
  try {
    let rejected = false;
    let rootSeen = false;
    const parser = new SaxesParser({ xmlns: true });
    parser.on("doctype", () => {
      rejected = true;
    });
    parser.on("opentag", (tag) => {
      if (!rootSeen) {
        rootSeen = true;
        rejected ||= tag.local.toLowerCase() === "html";
      }
    });
    const decoder = new TextDecoder(encoding, { fatal: true });
    for await (const chunk of createReadStream(filename)) {
      if (!Buffer.isBuffer(chunk)) {
        return undefined;
      }
      parser.write(decoder.decode(chunk, { stream: true }));
      if (rejected) {
        return undefined;
      }
    }
    parser.write(decoder.decode()).close();
    return rejected ? undefined : "xml";
  } catch {
    return undefined;
  }
};

export const validZip = async (filename: string): Promise<boolean> => {
  try {
    const zip = await openPromise(filename, {
      strictFileNames: true,
      validateEntrySizes: true,
    });
    try {
      let size = 0;
      for await (const entry of zip.eachEntry()) {
        size += entry.uncompressedSize;
        if (size > 1024 * 1024 * 1024) {
          return false;
        }
        let checksum = 0;
        const stream = await zip.openReadStreamPromise(entry);
        for await (const chunk of stream) {
          if (!Buffer.isBuffer(chunk)) {
            return false;
          }
          checksum = crc32(chunk, checksum);
        }
        if (checksum !== entry.crc32) {
          return false;
        }
      }
      return true;
    } finally {
      zip.close();
    }
  } catch {
    return false;
  }
};
