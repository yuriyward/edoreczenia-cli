import {
  CliError,
  getCommand,
  downloadCommand,
  listCommand,
  openCommand,
  unavailable,
} from "./errors.ts";
import { attachments, listedLetter, proofs } from "./letter-shapes.ts";
import type { Listed } from "./letter-shapes.ts";
import { allowMailboxRequest, messagePath, proofPath } from "./mailbox-gate.ts";
import type {
  AllowedRequest,
  Mailbox,
  MailRequest,
  Readable,
} from "./mailbox-gate.ts";
import { listInventory, listPage } from "./mailbox-lists.ts";
import { json, origins, record } from "./protocol.ts";
import type { Folder } from "./protocol.ts";

type Send = (
  request: MailRequest,
  allowed: AllowedRequest
) => Promise<Response>;

interface LetterPermission {
  kind: "readable" | "opening";
  folder: Folder;
  attachments: Set<string>;
  proofs: Set<string>;
}

const listedReadable = (entry: Listed): boolean =>
  entry.data.folder === "sent" ? entry.sentReadable : entry.receivedReadable;

export class MailboxClient {
  readonly #mailbox: Mailbox;
  readonly #send: Send;
  readonly #discoveredFolders = new Set<string>();
  readonly #permissions = new WeakMap<Readable, LetterPermission>();

  constructor(mailbox: Mailbox, send: Send) {
    this.#mailbox = { ...mailbox };
    this.#send = send;
  }

  async request(request: MailRequest): Promise<Response> {
    const allowed = allowMailboxRequest(
      request,
      this.#mailbox,
      this.#permissions,
      this.#discoveredFolders
    );
    if (allowed.opening === true && request.readable) {
      this.#permissions.delete(request.readable);
    }
    return await this.#send(request, allowed);
  }

  async list(folder: Folder, offset: number, limit: number) {
    return await listPage(
      async (request) => await this.request(request),
      this.#mailbox,
      folder,
      offset,
      limit
    );
  }

  #allow(entry: Listed, kind: LetterPermission["kind"]): Readable {
    const capability: Readable = Object.freeze({ id: entry.data.id });
    this.#permissions.set(capability, {
      attachments: new Set(),
      folder: entry.data.folder,
      kind,
      proofs: new Set(),
    });
    return capability;
  }

  async #inventory() {
    return await listInventory(
      async (request) => await this.request(request),
      this.#mailbox,
      (label) => {
        this.#discoveredFolders.add(label);
      }
    );
  }

  async inventory() {
    const inventory = await this.#inventory();
    const entries = [...inventory.entries.values()].map((entry) => ({
      folders: inventory.membership.get(entry.data.id) ?? [],
      letter: entry.data,
      readable: listedReadable(entry) ? this.#allow(entry, "readable") : null,
    }));
    return {
      complete: inventory.complete,
      entries,
      folders: inventory.folders,
    };
  }

  async #select(id: string) {
    const { entries, membership, stable } = await this.#inventory();
    const entry = entries.get(id);
    if (!entry) {
      if (!stable) {
        throw unavailable(listCommand);
      }
      throw new CliError(
        "LETTER_NOT_LISTED",
        "The letter was absent from the live lists.",
        listCommand
      );
    }
    return { entry, folders: membership.get(id) ?? [] };
  }

  async readable(id: string): Promise<Readable> {
    const { entry } = await this.#select(id);
    if (listedReadable(entry)) {
      return this.#allow(entry, "readable");
    }
    throw new CliError(
      "LETTER_UNOPENED",
      "The live lists do not establish that the letter is open.",
      listCommand,
      1,
      { letter: entry.listControls }
    );
  }

  async opening(id: string, confirmed: boolean) {
    if (!confirmed) {
      throw new CliError(
        "CONFIRMATION_REQUIRED",
        "Opening requires the owner's confirmation.",
        openCommand,
        2
      );
    }
    const { entry, folders } = await this.#select(id);
    if (!entry.mayOpen) {
      throw new CliError(
        "LETTER_OPEN_UNSUPPORTED",
        "This letter type cannot be opened here.",
        listCommand
      );
    }
    const explicit = !listedReadable(entry);
    if (explicit && entry.data.folder === "sent") {
      throw unavailable(openCommand);
    }
    return {
      explicit,
      folders,
      letter: entry.data,
      readable: this.#allow(entry, explicit ? "opening" : "readable"),
    };
  }

  async #get(path: string, readable: Readable): Promise<Response> {
    return await this.request({
      method: "GET",
      readable,
      url: new URL(path, origins.dashboard),
    });
  }

  async get(readable: Readable, recovery = getCommand) {
    const permission = this.#permissions.get(readable);
    const response = await this.#get(
      `${messagePath(this.#mailbox, readable.id)}?format=full`,
      readable
    );
    const body = await json(response);
    // Live, one id comes back as a list of one letter; the API contract also allows the bare letter.
    const letter = record(
      Array.isArray(body) && body.length === 1 ? body[0] : body
    );
    if (
      response.status === 202 ||
      record(letter.messageControlData).messageType === "Stub"
    ) {
      throw new CliError(
        "LETTER_PREPARING",
        "The portal is preparing the letter.",
        recovery
      );
    }
    if (
      response.status !== 200 ||
      record(letter.messageMetadata).messageId !== readable.id ||
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validate data received at the JSON boundary.
      typeof letter.textBody !== "string"
    ) {
      throw unavailable(recovery);
    }
    const files =
      letter.attachments === undefined
        ? null
        : attachments(letter.attachments, recovery);
    const evidence = proofs(letter.evidences, readable.id, recovery, true);
    if (permission?.kind === "opening") {
      this.#permissions.set(readable, { ...permission, kind: "readable" });
    }
    for (const file of files ?? []) {
      permission?.attachments.add(file.id);
    }
    for (const proof of evidence) {
      permission?.proofs.add(proof.id);
    }
    return {
      ...listedLetter(letter, permission?.folder ?? "received").data,
      attachments: files,
      proofs: evidence,
      textBody: letter.textBody,
    };
  }

  async proofList(readable: Readable) {
    const response = await this.#get(
      `${messagePath(this.#mailbox, readable.id)}/evidences`,
      readable
    );
    const body = await json(response);
    if (response.status !== 200) {
      throw unavailable(downloadCommand);
    }
    const evidence = proofs(
      Array.isArray(body) ? body : record(body).evidences,
      readable.id,
      downloadCommand
    );
    for (const proof of evidence) {
      this.#permissions.get(readable)?.proofs.add(proof.id);
    }
    return evidence;
  }

  async attachment(readable: Readable, id: string): Promise<Response> {
    return await this.#get(
      `${messagePath(this.#mailbox, readable.id)}/attachments/${encodeURIComponent(id)}`,
      readable
    );
  }

  async proof(readable: Readable, id: string): Promise<Response> {
    return await this.#get(
      `${proofPath(this.#mailbox)}${encodeURIComponent(id)}`,
      readable
    );
  }

  async zip(readable: Readable): Promise<Response> {
    return await this.#get(
      `${messagePath(this.#mailbox, readable.id)}/message-archive-file`,
      readable
    );
  }
}
