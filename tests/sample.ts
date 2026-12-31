import { createHash } from "node:crypto";

import { origins, realmPath } from "../src/protocol.ts";

export const sample = {
  access: "sample-access-private",
  attachment: "sample-attachment",
  closed: "sample-01",
  closedAttachment: "sample-closed-attachment",
  closedProof: "sample-closed-proof",
  company: "sample-company",
  cookie: "sample-cookie-private",
  identity: "sample-identity-private",
  mailbox: "sample-mailbox",
  opened: "sample-02",
  person: "00000000000",
  proof: "sample-proof",
  refresh: "sample-refresh-private",
  sent: "sample-03",
  text: "Sample private letter text.",
};

export const attachmentBytes = Buffer.from("sample attachment");
const proofIds = new Map([
  [sample.closed, sample.closedProof],
  [sample.opened, sample.proof],
]);
const attachmentIds = new Map([
  [sample.closed, sample.closedAttachment],
  [sample.opened, sample.attachment],
]);

export const proofBytes = Buffer.from('<?xml version="1.0"?><sample/>');
export const zipBytes = Buffer.from(
  "UEsDBBQAAAAIAHyEn13DdgvxCAAAAAYAAAAKAAAAc2FtcGxlLnR4dCtOzC3ISQUAUEsBAhQDFAAAAAgAfISfXcN2C/EIAAAABgAAAAoAAAAAAAAAAAAAAIABAAAAAHNhbXBsZS50eHRQSwUGAAAAAAEAAQA4AAAAMAAAAAAA",
  "base64"
);

export const cookies = () => ({
  cookies: ["KEYCLOAK_IDENTITY", "KEYCLOAK_SESSION", "AUTH_SESSION_ID"].map(
    (name) => ({
      domain: new URL(origins.dashboard).hostname,
      expires: name === "KEYCLOAK_SESSION" ? Date.now() / 1000 + 35_999 : -1,
      name,
      path: `${realmPath}/`,
      value: sample.cookie,
    })
  ),
});

export type Closed = "false" | "missing" | "deemed" | "stub";
export type FileFault =
  | "proof_html_root"
  | "proof_html_type"
  | "attachments_absent"
  | "wrong_hash"
  | "short_body"
  | "missing_proof"
  | "zip_large"
  | "zip_damaged"
  | "proof_list_down"
  | "unverified";

export const letter = (
  id: string,
  closed: Closed = "false",
  inSent = false,
  submissionDate?: string,
  fromAddress: string | null = inSent ? sample.mailbox : "sample-sender"
) => {
  const unopened = id === sample.closed;
  let opened: boolean | undefined = !unopened;
  if (unopened && closed === "missing") {
    opened = undefined;
  }
  if (unopened && closed === "stub") {
    opened = true;
  }
  return {
    messageControlData: {
      labels: [{ label: inSent ? "SENT" : "INBOX" }],
      messageType: unopened && closed === "stub" ? "Stub" : "Message",
      opened,
      status:
        unopened && closed === "deemed" ? "Uznana za doręczoną" : undefined,
    },
    messageMetadata: {
      from:
        fromAddress === null ? undefined : { eDeliveryAddress: fromAddress },
      messageId: id,
      service: "eDelivery",
      subject: sample.text,
      submissionDate,
    },
  };
};

export const proof = (id: string) => ({
  evidenceId: proofIds.get(id) ?? "other-proof",
  messageId: id,
  type: "D.1",
});

export const full = (id: string, fault?: FileFault) => ({
  ...letter(id, "false", id === sample.sent),
  attachments:
    fault === "attachments_absent"
      ? undefined
      : [
          {
            attachmentId: attachmentIds.get(id) ?? "other-attachment",
            file: {
              fileMetadata: {
                alg: "SHA3-512",
                contentType: "text/plain",
                filename: "../../sample.txt",
                hash:
                  fault === "unverified"
                    ? undefined
                    : createHash("sha3-512")
                        .update(
                          fault === "wrong_hash" ? "wrong" : attachmentBytes
                        )
                        .digest("base64"),
                size: attachmentBytes.length,
              },
            },
          },
        ],
  evidences: [proof(id)],
  textBody: sample.text,
});
