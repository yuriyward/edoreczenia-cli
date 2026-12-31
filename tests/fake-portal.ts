import {
  discoveryPath,
  mailboxPath,
  oidcPath,
  record,
} from "../src/protocol.ts";
import { fakeAuth } from "./fake-auth.ts";
import type { AuthScenario } from "./fake-auth.ts";
import {
  attachmentResponse,
  evidenceFor,
  fakePage,
  folderCounts,
  fullMessage,
} from "./mailbox-fixture.ts";
import type { MailboxFixture } from "./mailbox-fixture.ts";
import { proofBytes, sample, zipBytes } from "./sample.ts";
import type { Closed, FileFault } from "./sample.ts";

export interface Scenario extends AuthScenario {
  variant: Closed;
  duplicate: boolean;
  mailbox?: MailboxFixture;
  fileFault?: FileFault;
}

export const scenario = (): Scenario => ({
  accessSeconds: 300,
  company: false,
  cookieRefused: false,
  duplicate: false,
  logoutCalls: 0,
  logoutRefused: false,
  personal: 1,
  refreshes: 0,
  variant: "false",
});

interface Call {
  method: string;
  path: string;
  format: string | null;
  label: string | null;
  offset: string | null;
}

const metadata = async (
  request: Request,
  url: URL,
  setup: Scenario
): Promise<Response> => {
  const body = record(await request.json());
  const query = url.searchParams;
  if (
    request.method !== "POST" ||
    body.eDeliveryAddress !== sample.mailbox ||
    body.organizationEpuapID !== "sample-org" ||
    query.get("format") !== "metadata"
  ) {
    return new Response(null, { status: 400 });
  }
  const folder = query.get("label");
  const sort = query.get("sortColumn");
  if (
    query.get("sortDirection") !== "desc" ||
    query.get("service") !== "eDelivery" ||
    !(
      (folder !== null && folder !== "SENT" && sort === "receiptDate") ||
      (folder === "SENT" && sort === "submissionDate")
    )
  ) {
    return new Response(null, { status: 400 });
  }
  const offset = Number(query.get("offset"));
  const limit = Number(query.get("limit"));
  return fakePage(setup, folder ?? "", offset, limit);
};

const archive = (fault?: FileFault): Response => {
  if (fault === "zip_large") {
    return new Response(sample.text, { status: 413 });
  }
  const bytes = Buffer.from(zipBytes);
  if (fault === "zip_damaged") {
    const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    bytes[central + 16] = (bytes[central + 16] + 1) % 256;
  }
  return new Response(bytes);
};

const messages = async (
  request: Request,
  url: URL,
  setup: Scenario
): Promise<Response> => {
  const prefix = `${mailboxPath}/${sample.mailbox}/messages/`;
  if (!url.pathname.startsWith(prefix)) {
    return new Response(null, { status: 404 });
  }
  const [id, ...tail] = url.pathname.slice(prefix.length).split("/");
  const path = tail.join("/");
  if (path === "evidences") {
    return setup.fileFault === "proof_list_down"
      ? new Response(sample.text, { status: 503 })
      : Response.json({ evidences: evidenceFor(id, setup) });
  }
  if (path.startsWith("attachments/")) {
    return attachmentResponse(setup);
  }
  if (path === "message-archive-file") {
    return archive(setup.fileFault);
  }
  return url.searchParams.get("format") === "full"
    ? await fullMessage(request, id, setup)
    : new Response(null, { status: 400 });
};

const proofResponse = (fault?: FileFault): Response => {
  if (fault === "missing_proof") {
    return new Response(sample.text, { status: 404 });
  }
  if (fault === "proof_html_root") {
    return new Response("<html><body>Sample maintenance</body></html>", {
      headers: { "Content-Type": "application/xml" },
    });
  }
  if (fault === "proof_html_type") {
    return new Response(proofBytes, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
  return new Response(proofBytes);
};

export const fakePortal = (setup = scenario()) => {
  const calls: Call[] = [];
  const auth = fakeAuth(setup);
  const server = Bun.serve({
    async fetch(request) {
      const url = new URL(request.url);
      const { pathname } = url;
      const { method } = request;
      calls.push({
        format: url.searchParams.get("format"),
        label: url.searchParams.get("label"),
        method,
        offset: url.searchParams.get("offset"),
        path: pathname,
      });
      if (pathname.startsWith("/auth/") || pathname === discoveryPath) {
        return (
          (await auth(request, url)) ?? new Response(null, { status: 404 })
        );
      }
      if (request.headers.get("authorization") !== `Bearer ${sample.access}`) {
        return new Response(null, { status: 401 });
      }
      if (pathname === `${mailboxPath}/numberMessages`) {
        return await folderCounts(request, url, setup);
      }
      if (pathname === `${mailboxPath}/messages`) {
        return await metadata(request, url, setup);
      }
      if (
        pathname.startsWith(`${mailboxPath}/${sample.mailbox}/evidences/purde/`)
      ) {
        return (
          setup.mailbox?.proofFile?.(pathname.split("/").at(-1) ?? "") ??
          proofResponse(setup.fileFault)
        );
      }
      return await messages(request, url, setup);
    },
    hostname: "127.0.0.1",
    idleTimeout: 0,
    port: 0,
  });
  const base = server.url.origin;
  const bases = { app: base, dashboard: base };
  return { bases, calls, server, setup };
};

export const isUnopenedContent = (call: Call): boolean => {
  const segments = call.path.split("/");
  return (
    segments.includes(sample.closed) ||
    segments.includes(sample.closedProof) ||
    segments.includes(sample.closedAttachment)
  );
};

export const isLogout = (call: Call): boolean =>
  call.path === `${oidcPath}/logout`;
