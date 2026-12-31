import { listCommand, unavailable } from "./errors.ts";
import {
  address,
  boolean,
  identifier,
  labels,
  number,
  record,
  string,
} from "./protocol.ts";
import type { Folder, JsonObject } from "./protocol.ts";

const isoDate =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/u;
const states = new Set([
  "W trakcie weryfikacji",
  "Przekazana do realizacji",
  "Odrzucona",
  "Nadana",
  "Wysłana",
  "Czeka na doręczenie",
  "Doręczona",
  "Uznana za doręczoną",
  "Niedoręczona",
]);
const types = new Set(["Message", "Stub", "Evidence", "massMessageGrouped"]);

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Validate data received at the JSON boundary.
const date = (value: unknown): string | undefined =>
  isoDate.test(string(value) ?? "") ? string(value) : undefined;

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Validate data received at the JSON boundary.
const party = (value: unknown) => {
  const item = record(value);
  const contributor = record(item.contributor);
  return {
    address: string(item.eDeliveryAddress),
    name:
      string(contributor.companyName) ??
      ([string(contributor.firstName), string(contributor.lastName)]
        .filter(Boolean)
        .join(" ") ||
        undefined),
  };
};

const known = (
  value: string | undefined,
  choices: ReadonlySet<string>
): string | undefined =>
  value !== undefined && choices.has(value) ? value : undefined;

interface Origin {
  folder: Folder;
  known: boolean;
}

const messageOrigin = (
  listedFolder: Folder,
  sender: string | undefined,
  ownAddress: string | undefined,
  alsoReceived: boolean
): Origin => {
  if (ownAddress === undefined) {
    return { folder: listedFolder, known: true };
  }
  if (!address(sender) || (sender === ownAddress && alsoReceived)) {
    return { folder: "received", known: false };
  }
  return { folder: sender === ownAddress ? "sent" : "received", known: true };
};

const receivedLabel = ({ label, messageLocation }: JsonObject): boolean =>
  label === labels.received ||
  messageLocation === labels.received ||
  label === "UNREAD";

const epuapLabel = ({ label, messageLocation }: JsonObject): boolean =>
  label === "EPUAP" || messageLocation === "EPUAP";

export const listedLetter = (
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Validate data received at the JSON boundary.
  value: unknown,
  folder: Folder,
  ownAddress?: string
) => {
  const item = record(value);
  const meta = record(item.messageMetadata);
  const control = record(item.messageControlData);
  const id = meta.messageId;
  if (!identifier(id)) {
    throw unavailable(listCommand);
  }
  const locations = Array.isArray(control.labels)
    ? control.labels.map(record)
    : [];
  const alsoReceived = locations.some(receivedLabel);
  const from = party(meta.from);
  const origin = messageOrigin(folder, from.address, ownAddress, alsoReceived);
  const opened = origin.known ? boolean(control.opened) : null;
  const type = string(control.messageType);
  const status = string(control.status);
  const days = number(control.daysToReceive);
  const listControls = {
    daysToReceive: Number.isSafeInteger(days) ? days : undefined,
    eventDate: date(meta.eventDate),
    folder: origin.folder,
    id,
    opened,
    receiptDate: date(meta.receiptDate),
    status: known(status, states),
    submissionDate: date(meta.submissionDate),
    timestamp: date(meta.timestamp),
    type: known(type, types),
  };
  const epuap =
    string(meta.service)?.toLowerCase() === "epuap" ||
    locations.some(epuapLabel);
  const delivery = meta.service === undefined || meta.service === "eDelivery";
  const readableType = delivery && (type === undefined || type === "Message");
  return {
    data: {
      ...listControls,
      caseId: string(meta.caseId),
      from,
      originKnown: origin.known ? undefined : false,
      subject: string(meta.subject),
      to: Array.isArray(meta.to) ? meta.to.map(party) : [],
    },
    listControls,
    mayOpen: !epuap && delivery && (readableType || type === "Stub"),
    receivedReadable: !epuap && readableType && opened === true,
    sentReadable: !epuap && readableType && !alsoReceived,
  };
};

export type Listed = ReturnType<typeof listedLetter>;

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Validate data received at the JSON boundary.
const table = (value: unknown, key: string, optional = false): unknown[] => {
  if (Array.isArray(value)) {
    return value;
  }
  if (value === undefined && optional) {
    return [];
  }
  throw unavailable(key);
};

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Validate data received at the JSON boundary.
export const attachments = (value: unknown, recovery: string) =>
  table(value, recovery).map((entry) => {
    const item = record(entry);
    const id = item.attachmentId;
    if (!identifier(id)) {
      throw unavailable(recovery);
    }
    const meta = record(record(item.file).fileMetadata);
    const size = number(meta.size);
    return {
      algorithm: string(meta.alg),
      contentType: string(meta.contentType),
      hash: string(meta.hash),
      id,
      name: string(meta.filename),
      size:
        size !== undefined && Number.isSafeInteger(size) && size >= 0
          ? size
          : undefined,
    };
  });

export const proofs = (
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Validate data received at the JSON boundary.
  value: unknown,
  id: string,
  recovery: string,
  optional = false
) =>
  table(value, recovery, optional).map((entry) => {
    const evidence = record(entry);
    if (!identifier(evidence.evidenceId) || evidence.messageId !== id) {
      throw unavailable(recovery);
    }
    return {
      createDate: date(evidence.createDate),
      eventDate: date(evidence.eventDate),
      id: evidence.evidenceId,
      type: string(evidence.type),
    };
  });

export type Attachment = ReturnType<typeof attachments>[number];
export type Proof = ReturnType<typeof proofs>[number];
