import { listCommand, unavailable } from "./errors.ts";
import { listedLetter } from "./letter-shapes.ts";
import type { Listed } from "./letter-shapes.ts";
import { countsRequest, draftsLabel, listRequest } from "./mailbox-gate.ts";
import type { Mailbox, MailRequest } from "./mailbox-gate.ts";
import { json, labels, number, pageSize, record, string } from "./protocol.ts";
import type { Folder } from "./protocol.ts";

interface Page {
  total: number;
  entries: Listed[];
  next: number | null;
}

type Request = (request: MailRequest) => Promise<Response>;

interface FolderCount {
  label: string;
  total: number | null;
}

interface FolderDiscovery {
  folders: FolderCount[];
  reliable: boolean;
}

export interface FolderReport {
  label: string;
  expected: number | null;
  observed: number;
  stable: boolean;
}

interface Scan {
  entries: Map<string, Listed>;
  pages: number;
  total: number;
}

export interface Inventory {
  entries: Map<string, Listed>;
  membership: Map<string, string[]>;
  folders: FolderReport[] | "unknown";
  complete: boolean;
  stable: boolean;
}

const count = (value: number | undefined): value is number =>
  value !== undefined && Number.isSafeInteger(value) && value >= 0;

const fallbackFolders = (): FolderCount[] => [
  { label: labels.received, total: null },
  { label: labels.sent, total: null },
];

const parseCounts = async (
  response: Response
): Promise<FolderDiscovery | null> => {
  const data = await json(response);
  if (response.status !== 200 || !Array.isArray(data)) {
    return null;
  }
  const folders = new Map<string, number | null>();
  let reliable = true;
  for (const entry of data) {
    const item = record(entry);
    const label = string(item.label);
    if (label === undefined) {
      reliable = false;
      continue;
    }
    if (draftsLabel(label)) {
      continue;
    }
    const total = number(item.total);
    folders.set(label, count(total) && !folders.has(label) ? total : null);
  }
  if (folders.size === 0) {
    return null;
  }
  for (const { label } of fallbackFolders()) {
    if (!folders.has(label)) {
      folders.set(label, null);
    }
  }
  return {
    folders: [...folders].map(([label, total]) => ({ label, total })),
    reliable,
  };
};

const sameIds = (left: Scan, right: Scan): boolean =>
  left.total === right.total &&
  left.entries.size === right.entries.size &&
  [...left.entries.keys()].every((key) => right.entries.has(key));

const page = async (
  request: Request,
  mailbox: Mailbox,
  label: string,
  offset: number,
  limit: number
): Promise<Page> => {
  const folder = label === labels.sent ? "sent" : "received";
  const response = await request(
    listRequest(mailbox, folder, offset, limit, label)
  );
  const { total: rawTotal, messages } = record(await json(response));
  const total = number(rawTotal);
  if (
    response.status !== 200 ||
    !count(total) ||
    !Array.isArray(messages) ||
    messages.length > limit
  ) {
    throw unavailable(listCommand);
  }
  const end = offset + messages.length;
  if (
    (messages.length === 0 && offset < total) ||
    (messages.length > 0 && end > total)
  ) {
    throw unavailable(listCommand);
  }
  const ownAddress =
    label === labels.sent || label === labels.received
      ? undefined
      : mailbox.address;
  return {
    entries: messages.map((entry) => listedLetter(entry, folder, ownAddress)),
    next: end < total ? end : null,
    total,
  };
};

export const listPage = async (
  request: Request,
  mailbox: Mailbox,
  folder: Folder,
  offset: number,
  limit: number
) => {
  const result = await page(request, mailbox, labels[folder], offset, limit);
  return {
    complete: result.next === null,
    folder,
    letters: result.entries.map((entry) => entry.data),
    nextCursor: result.next === null ? null : `${folder}:${result.next}`,
    total: result.total,
  };
};

const scanFolder = async (
  request: Request,
  mailbox: Mailbox,
  label: string
): Promise<Scan> => {
  const entries = new Map<string, Listed>();
  let total: number | undefined;
  let offset: number | null = 0;
  let pages = 0;
  while (offset !== null) {
    // oxlint-disable-next-line no-await-in-loop -- The next offset comes from this page.
    const result = await page(request, mailbox, label, offset, pageSize);
    total ??= result.total;
    pages += 1;
    if (total !== result.total) {
      throw unavailable(listCommand);
    }
    for (const entry of result.entries) {
      if (entries.has(entry.data.id)) {
        throw unavailable(listCommand);
      }
      entries.set(entry.data.id, entry);
    }
    offset = result.next;
  }
  return { entries, pages, total: total ?? 0 };
};

const stableFolder = async (
  request: Request,
  mailbox: Mailbox,
  label: string,
  expected: number | null
) => {
  let previous: Scan | null = null;
  let accepted: Scan | null = null;
  let observed = 0;
  // oxlint-disable no-await-in-loop -- A changing list must settle across consecutive scans.
  for (let pass = 0; pass < 4; pass += 1) {
    const current = await scanFolder(request, mailbox, label).catch(() => null);
    if (current) {
      observed = current.entries.size;
      if (
        current.pages === 1 ||
        (previous !== null && sameIds(previous, current))
      ) {
        accepted = current;
        break;
      }
    }
    previous = current;
  }
  // oxlint-enable no-await-in-loop
  return {
    entries: accepted?.entries ?? new Map<string, Listed>(),
    report: { expected, label, observed, stable: accepted !== null },
  };
};

const preferReceived = (
  previous: Listed | undefined,
  current: Listed
): boolean =>
  previous === undefined ||
  (current.data.folder === "received" &&
    (previous.data.folder === "sent" ||
      (previous.receivedReadable && !current.receivedReadable)));

const protectSent = async (
  request: Request,
  mailbox: Mailbox,
  entries: Map<string, Listed>,
  membership: Map<string, string[]>,
  stable: boolean
): Promise<boolean> => {
  const sent = [...entries].filter(([, entry]) => entry.data.folder === "sent");
  if (sent.length === 0) {
    return stable;
  }
  const inbox = stable
    ? await scanFolder(request, mailbox, labels.received).catch(() => null)
    : null;
  const observed = [...membership].filter(([, locations]) =>
    locations.includes(labels.received)
  );
  if (
    inbox !== null &&
    inbox.entries.size === observed.length &&
    observed.every(([id]) => inbox.entries.has(id))
  ) {
    return true;
  }
  for (const [id, entry] of sent) {
    entries.set(id, { ...entry, sentReadable: false });
  }
  return false;
};

export const listInventory = async (
  request: Request,
  mailbox: Mailbox,
  discover: (label: string) => void
): Promise<Inventory> => {
  const counts = await request(countsRequest(mailbox))
    .then(parseCounts)
    .catch(() => null);
  const folders = counts?.folders ?? fallbackFolders();
  const reports: FolderReport[] = [];
  const entries = new Map<string, Listed>();
  const membership = new Map<string, string[]>();
  // oxlint-disable no-await-in-loop -- Read folders in sequence to avoid bursts against the portal.
  for (const { label, total } of folders) {
    discover(label);
    const scan = await stableFolder(request, mailbox, label, total);
    reports.push(scan.report);
    for (const [id, entry] of scan.entries) {
      membership.set(id, [...(membership.get(id) ?? []), label]);
      if (preferReceived(entries.get(id), entry)) {
        entries.set(id, entry);
      }
    }
  }
  // oxlint-enable no-await-in-loop
  const stable = reports.every((report) => report.stable);
  const receivedStable = reports.some(
    (report) => report.label === labels.received && report.stable
  );
  const safe = await protectSent(
    request,
    mailbox,
    entries,
    membership,
    receivedStable
  );
  const countsMatch = reports.every(
    ({ expected, observed }) => expected === observed
  );
  return {
    complete: counts?.reliable === true && stable && safe && countsMatch,
    entries,
    folders: counts === null ? "unknown" : reports,
    membership,
    stable,
  };
};
