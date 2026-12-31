import { createHash } from "node:crypto";

import { scenario } from "./fake-portal.ts";
import { attachmentBytes, letter, proofBytes, sample } from "./sample.ts";

const attachment = (attachmentId: string, filename: string) => ({
  attachmentId,
  file: {
    fileMetadata: {
      alg: "SHA3-512",
      contentType: "application/pdf",
      filename,
      hash: createHash("sha3-512").update(attachmentBytes).digest("base64"),
      size: attachmentBytes.length,
    },
  },
});

export const sampleMessage =
  "W załączeniu przekazujemy przykładowe zaświadczenie.\n\n<img src='sample.png'>";
export const readableFixture = () => {
  const newer = letter(sample.opened, "false", false, "2026-12-30T09:30:00Z");
  const detailed = {
    ...newer,
    messageMetadata: {
      ...newer.messageMetadata,
      caseId: "SP-42",
      from: {
        contributor: { companyName: "Przykładowy Urząd Łódź" },
        eDeliveryAddress: "sample-sender",
      },
      receiptDate: "2026-12-31T08:00:00Z",
      subject: "Zaświadczenie dla Pani Żółć",
      to: [
        {
          contributor: { firstName: "Agnieszka", lastName: "Żółć" },
          eDeliveryAddress: sample.mailbox,
        },
      ],
    },
  };
  const long = letter("sample-long", "false", false, "2026-12-24T11:00:00Z");
  long.messageMetadata.subject = "Ż".repeat(300);
  const twin = letter(
    "sample-long-copy",
    "false",
    false,
    "2026-12-24T11:00:00Z"
  );
  twin.messageMetadata.subject = long.messageMetadata.subject;
  const empty = letter(sample.closed, "false", false, "2026-12-27T18:00:00Z");
  empty.messageMetadata.subject = "";
  const attachments = [
    attachment(sample.attachment, "Załącznik Łódź.pdf"),
    attachment("sample-duplicate", "Załącznik Łódź.pdf"),
    attachment("sample-unsafe", "../..\\.ukryty\u0007.pdf"),
    attachment("sample-reserved", "letter.md"),
    attachment("sample-long-name", `${"Ż".repeat(300)}.pdf`),
  ];
  const evidence = [
    {
      eventDate: "2026-12-31T08:15:00Z",
      evidenceId: "sample-dated-xml",
      messageId: sample.opened,
      type: "D.1",
    },
    {
      createDate: "2026-12-31T08:20:00Z",
      evidenceId: "sample-dated-pdf",
      messageId: sample.opened,
      type: "D.1",
    },
    {
      evidenceId: "sample-duplicate-xml",
      messageId: sample.opened,
      type: "D.1",
    },
  ];
  return {
    ...scenario(),
    mailbox: {
      attachments: {
        [sample.opened]: attachments,
        "sample-long": [],
        "sample-long-copy": [],
      },
      evidence: {
        [sample.opened]: evidence,
        "sample-long": [],
        "sample-long-copy": [],
      },
      folders: { INBOX: [long, empty, detailed, twin], SENT: [] },
      proofFile: (id: string) =>
        new Response(
          id === "sample-dated-pdf" ? "%PDF-1.4\n%%EOF" : proofBytes
        ),
      texts: { [sample.opened]: sampleMessage },
    },
  };
};
