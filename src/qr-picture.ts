import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import path from "node:path";

import { qrError, qrInvalid } from "./qr-diagnostics.ts";

const prefix = "data:image/png;base64,";
const signature = "89504e470d0a1a0a";

export const pngBytes = (data: string): Buffer => {
  const encoded = data.slice(prefix.length);
  if (
    !data.startsWith(prefix) ||
    encoded.length > 1024 * 1024 ||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded)
  ) {
    throw qrInvalid(
      "The QR image is not a PNG data URL or exceeds its size limit.",
      "picture"
    );
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.subarray(0, 8).toString("hex") !== signature) {
    throw qrInvalid("The QR image has an invalid PNG signature.", "picture");
  }
  return bytes;
};

const fileError = () =>
  qrError(
    "QR_FILE_ERROR",
    "Could not publish or remove the QR picture. Use a new file in a writable private folder.",
    "Could not publish or remove the PNG at the supplied path.",
    "picture"
  );

export class QrPicture {
  readonly path: string;
  #published?: Stats;

  constructor(filename: string) {
    this.path = path.resolve(filename);
  }

  #ownsPath(): boolean {
    const stat = lstatSync(this.path, { throwIfNoEntry: false });
    return (
      stat !== undefined &&
      stat.dev === this.#published?.dev &&
      stat.ino === this.#published.ino
    );
  }

  write(bytes: Buffer): void {
    try {
      const directory = mkdtempSync(
        path.join(path.dirname(this.path), ".edor-qr-")
      );
      try {
        const temp = path.join(directory, "picture");
        writeFileSync(temp, bytes, { flag: "wx", mode: 0o600 });
        chmodSync(temp, 0o600);
        const stat = lstatSync(temp);
        if (this.#published) {
          if (!this.#ownsPath()) {
            throw fileError();
          }
          renameSync(temp, this.path);
        } else {
          linkSync(temp, this.path);
        }
        this.#published = stat;
      } finally {
        rmSync(directory, { force: true, recursive: true });
      }
    } catch {
      throw fileError();
    }
  }

  remove(): void {
    try {
      if (this.#published && this.#ownsPath()) {
        unlinkSync(this.path);
      }
    } catch {
      throw fileError();
    }
  }
}
