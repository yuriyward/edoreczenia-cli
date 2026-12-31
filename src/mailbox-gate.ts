import { denied } from "./errors.ts";
import {
  address,
  hasKeys,
  labels,
  mailboxPath,
  origins,
  pageSize,
  portalOrigin,
  record,
  string,
} from "./protocol.ts";
import type { Folder } from "./protocol.ts";

export interface Mailbox {
  address: string;
  organizationId?: string;
}

export interface Readable {
  readonly id: string;
}

export interface Permission {
  kind: "readable" | "opening";
  attachments: ReadonlySet<string>;
  proofs: ReadonlySet<string>;
}

export interface MailRequest {
  url: URL;
  method: "GET" | "POST";
  body?: object;
  readable?: Readable;
}

export interface AllowedRequest {
  path: string;
  accept: string;
  opening?: boolean;
  file?: boolean;
}

const jsonRequest = (path: string): AllowedRequest => ({
  accept: "application/json",
  path,
});
const binaryRequest = (path: string): AllowedRequest => ({
  accept: "application/octet-stream,application/json",
  file: true,
  path,
});

const listPath = `${mailboxPath}/messages`;
const countsPath = `${mailboxPath}/numberMessages`;

const draftLabels = new Set(["DRAFT", "DRAFTS"]);

export const draftsLabel = (label: string): boolean =>
  draftLabels.has(label.toUpperCase());

export const folderLabel = (label: string): boolean =>
  label.length > 0 && !draftsLabel(label);

// Counts use organizationEpuapId. Live message lists use organizationEpuapID.
export const countsRequest = (mailbox: Mailbox): MailRequest => ({
  body: {
    eDeliveryAddress: mailbox.address,
    ...(mailbox.organizationId !== undefined && {
      organizationEpuapId: mailbox.organizationId,
    }),
  },
  method: "POST",
  url: new URL(`${countsPath}?service=eDelivery`, origins.dashboard),
});

const matchingBody = (request: MailRequest, expected: MailRequest): boolean => {
  const fields = record(request.body);
  const expectedBody = record(expected.body);
  return (
    hasKeys(fields, ...Object.keys(expectedBody)) &&
    Object.keys(expectedBody).every((key) => fields[key] === expectedBody[key])
  );
};

export const listRequest = (
  mailbox: Mailbox,
  folder: Folder,
  offset: number,
  limit: number,
  label = labels[folder]
): MailRequest => {
  const url = new URL(listPath, origins.dashboard);
  url.search = new URLSearchParams({
    format: "metadata",
    label,
    limit: String(limit),
    offset: String(offset),
    service: "eDelivery",
    sortColumn: folder === "sent" ? "submissionDate" : "receiptDate",
    sortDirection: "desc",
  }).toString();
  return {
    body: {
      eDeliveryAddress: mailbox.address,
      ...(mailbox.organizationId !== undefined && {
        organizationEpuapID: mailbox.organizationId,
      }),
    },
    method: "POST",
    url,
  };
};

const allowedList = (
  request: MailRequest,
  mailbox: Mailbox,
  discoveredFolders?: ReadonlySet<string>
): boolean => {
  const { url, method } = request;
  const query = url.searchParams;
  const label = string(query.get("label"));
  if (
    label === undefined ||
    !folderLabel(label) ||
    (label !== labels.received &&
      label !== labels.sent &&
      discoveredFolders?.has(label) !== true)
  ) {
    return false;
  }
  const folder = label === labels.sent ? "sent" : "received";
  const offset = Number(query.get("offset"));
  const limit = Number(query.get("limit"));
  const expected = listRequest(mailbox, folder, offset, limit, label);
  return (
    method === "POST" &&
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    Number.isSafeInteger(limit) &&
    limit >= 1 &&
    limit <= pageSize &&
    query.size === expected.url.searchParams.size &&
    [...expected.url.searchParams].every(
      ([key, value]) => query.get(key) === value
    ) &&
    matchingBody(request, expected)
  );
};

export const messagePath = (mailbox: Mailbox, id: string): string =>
  `${mailboxPath}/${mailbox.address}/messages/${id}`;

export const proofPath = (mailbox: Mailbox): string =>
  `${mailboxPath}/${mailbox.address}/evidences/purde/`;

const idAfter = (path: string, prefix: string): string =>
  path.startsWith(prefix) ? path.slice(prefix.length) : "";

const contentPath = (
  request: MailRequest,
  mailbox: Mailbox,
  readable: Readable,
  permission: Permission
): AllowedRequest | undefined => {
  const { url, method, body } = request;
  const base = messagePath(mailbox, readable.id);
  if (
    portalOrigin(url) !== "dashboard" ||
    method !== "GET" ||
    body !== undefined
  ) {
    return undefined;
  }
  const masked = `${mailboxPath}/{mailbox}/messages/{letter}`;
  if (url.pathname === base && url.search === "?format=full") {
    return { ...jsonRequest(masked), opening: permission.kind === "opening" };
  }
  if (permission.kind === "opening" || url.search) {
    return undefined;
  }
  const attachmentId = idAfter(url.pathname, `${base}/attachments/`);
  const evidenceId = idAfter(url.pathname, proofPath(mailbox));
  if (attachmentId && permission.attachments.has(attachmentId)) {
    return binaryRequest(`${masked}/attachments/{attachment}`);
  }
  if (evidenceId && permission.proofs.has(evidenceId)) {
    return binaryRequest(`${mailboxPath}/{mailbox}/evidences/purde/{proof}`);
  }
  if (url.pathname === `${base}/evidences`) {
    return jsonRequest(`${masked}/evidences`);
  }
  if (url.pathname === `${base}/message-archive-file`) {
    return {
      accept: "application/zip,application/json",
      file: true,
      path: `${masked}/message-archive-file`,
    };
  }
  return undefined;
};

export const allowMailboxRequest = (
  request: MailRequest,
  mailbox: Mailbox,
  permissions: WeakMap<Readable, Permission>,
  discoveredFolders?: ReadonlySet<string>
): AllowedRequest => {
  if (!address(mailbox.address)) {
    return denied();
  }
  if (
    portalOrigin(request.url) === "dashboard" &&
    request.url.pathname === listPath &&
    allowedList(request, mailbox, discoveredFolders)
  ) {
    return jsonRequest(listPath);
  }
  const counts = countsRequest(mailbox);
  if (
    portalOrigin(request.url) === "dashboard" &&
    request.method === counts.method &&
    request.url.href === counts.url.href &&
    matchingBody(request, counts)
  ) {
    return jsonRequest(countsPath);
  }
  const { readable } = request;
  const permission = readable && permissions.get(readable);
  const path =
    readable &&
    permission &&
    contentPath(request, mailbox, readable, permission);
  return path ?? denied();
};
