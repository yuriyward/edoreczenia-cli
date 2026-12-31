import { record } from "../src/protocol.ts";
import { attachmentBytes, full, letter, proof, sample } from "./sample.ts";
import type { Closed, FileFault } from "./sample.ts";

type Item = ReturnType<typeof letter>;
type Evidence = ReturnType<typeof proof> & {
  createDate?: string;
  eventDate?: string;
};

export interface MailboxFixture {
  attachment?: () => Response;
  attachments?: Record<string, ReturnType<typeof full>["attachments"]>;
  proofFile?: (id: string) => Response | undefined;
  texts?: Record<string, string>;
  folders?: Record<string, Item[]>;
  evidence?: Record<string, Evidence[]>;
  unknownFolders?: boolean;
  totals?: Record<string, number>;
  offsetShift?: boolean;
  openingDelayMs?: number;
  opening?: ("opened" | "pending" | "stub" | "timeout")[];
}

interface Setup {
  variant: Closed;
  duplicate: boolean;
  mailbox?: MailboxFixture;
  fileFault?: FileFault;
}

export const fakeFolders = (setup: Setup): Record<string, Item[]> =>
  setup.mailbox?.folders ?? {
    INBOX: [letter(sample.closed, setup.variant), letter(sample.opened)],
    SENT: [
      letter(sample.sent, "false", true),
      ...(setup.duplicate ? [letter(sample.closed, "false", true)] : []),
    ],
  };

export const folderCounts = async (
  request: Request,
  url: URL,
  setup: Setup
): Promise<Response> => {
  const { eDeliveryAddress, organizationEpuapId } = record(
    await request.json()
  );
  if (
    request.method !== "POST" ||
    url.search !== "?service=eDelivery" ||
    eDeliveryAddress !== sample.mailbox ||
    organizationEpuapId !== "sample-org"
  ) {
    return new Response(null, { status: 400 });
  }
  if (setup.mailbox?.unknownFolders === true) {
    return Response.json({ folders: "unknown" });
  }
  return Response.json(
    Object.entries(fakeFolders(setup)).map(([label, items]) => ({
      label,
      total: setup.mailbox?.totals?.[label] ?? items.length,
    }))
  );
};

export const fakePage = (
  setup: Setup,
  label: string,
  offset: number,
  limit: number
): Response => {
  const folders = fakeFolders(setup);
  if (!Object.hasOwn(folders, label)) {
    return new Response(null, { status: 404 });
  }
  const items = folders[label];
  if (label === "INBOX" && offset > 0 && setup.mailbox?.offsetShift === true) {
    setup.mailbox.offsetShift = false;
    return Response.json({
      messages: items.slice(offset - 1, offset - 1 + limit),
      total: items.length,
    });
  }
  return Response.json({
    messages: items.slice(offset, offset + limit),
    total: items.length,
  });
};

export const evidenceFor = (id: string, setup: Setup): Evidence[] =>
  setup.mailbox?.evidence?.[id] ?? [proof(id)];

const openResult = async (
  request: Request,
  id: string,
  setup: Setup
): Promise<Response | null> => {
  if (id !== sample.closed) {
    return null;
  }
  const action = setup.mailbox?.opening?.shift();
  if (action === "pending") {
    return Response.json({ status: "preparing" }, { status: 202 });
  }
  if (action === "stub") {
    return Response.json([letter(id, "stub")]);
  }
  if (action === "timeout") {
    const abort = Promise.withResolvers<undefined>();
    request.signal.addEventListener(
      "abort",
      () => {
        abort.resolve();
      },
      { once: true }
    );
    await abort.promise;
    return new Response(null, { status: 504 });
  }
  if (action === "opened") {
    await Bun.sleep(setup.mailbox?.openingDelayMs ?? 0);
    const item = fakeFolders(setup).INBOX.find(
      (entry) => entry.messageMetadata.messageId === id
    );
    if (item) {
      item.messageControlData.opened = true;
      item.messageControlData.messageType = "Message";
    }
  }
  return null;
};

export const fullMessage = async (
  request: Request,
  id: string,
  setup: Setup
): Promise<Response> => {
  const result = await openResult(request, id, setup);
  if (result) {
    return result;
  }
  const body = full(id, setup.fileFault);
  return Response.json([
    {
      ...body,
      attachments: setup.mailbox?.attachments?.[id] ?? body.attachments,
      evidences: evidenceFor(id, setup),
      textBody: setup.mailbox?.texts?.[id] ?? body.textBody,
    },
  ]);
};

export const attachmentResponse = (setup: Setup): Response => {
  if (setup.mailbox?.attachment) {
    return setup.mailbox.attachment();
  }
  const bytes =
    setup.fileFault === "short_body"
      ? attachmentBytes.subarray(0, -1)
      : attachmentBytes;
  return new Response(bytes);
};
