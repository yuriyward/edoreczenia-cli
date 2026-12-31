import path from "node:path";

import { letterDate } from "./archive-read.ts";
import type {
  ArchivedLetter,
  ArchivedPart,
  CompleteSync,
  Letter,
} from "./archive-types.ts";

export interface ExportedLetter extends ArchivedLetter {
  directory: string;
  missing: {
    attachmentList: boolean;
    content: boolean;
    parts: Pick<ArchivedPart, "id" | "kind" | "name" | "status">[];
    proofList: boolean;
  };
  parts: ArchivedPart[];
  text: string | null;
}

const singleLine = (value: string): string =>
  value.replaceAll(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();

const subject = (letter: Letter): string =>
  singleLine(letter.subject ?? "") || "No subject";

const markdownText = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll(/[\\`*_[\]]/gu, "\\$&");

const messageText = (text: string): string =>
  markdownText(text.replaceAll(/\r\n?/gu, "\n"))
    .replaceAll(/^(?<indent> {0,3})(?<mark>[#=+~-])/gmu, "$<indent>\\$<mark>")
    .replaceAll(
      /^(?<number> {0,3}\d+)(?<mark>[.)])(?=\s)/gmu,
      "$<number>\\$<mark>"
    );

const link = (label: string, file: string): string => {
  const target = file
    .split("/")
    .map((part) =>
      encodeURIComponent(part).replaceAll(/[()]/gu, (character) =>
        character === "(" ? "%28" : "%29"
      )
    )
    .join("/");
  return `[${markdownText(singleLine(label))}](${target})`;
};

const party = ({ address, name }: Letter["from"]): string => {
  const label = singleLine(name ?? "");
  const destination = singleLine(address ?? "");
  if (label && destination && label !== destination) {
    return `${label} (${destination})`;
  }
  return label || destination || "Unknown";
};

const state = (letter: Letter): string => {
  const received = letter.opened === true ? "Opened" : "Unopened";
  const progress = letter.folder === "sent" ? "Sent" : received;
  return letter.status === undefined
    ? progress
    : `${progress} · ${letter.status}`;
};

const field = (label: string, value: string): string =>
  `- ${label}: ${markdownText(singleLine(value))}`;

const dates = (letter: Letter): string[] => {
  const values = [
    ["Submitted", letter.submissionDate],
    ["Received", letter.receiptDate],
    ["Event date", letter.eventDate],
    ["Recorded", letter.timestamp],
  ] as const;
  const lines = values.flatMap(([label, value]) =>
    value === undefined ? [] : [field(label, value)]
  );
  return lines.length === 0 ? ["- Dates: Unknown"] : lines;
};

const size = (bytes: number | null): string => {
  if (bytes === null) {
    return "Size unknown";
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  }
  return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${bytes} B`;
};

const partLine = (part: ArchivedPart, directory: string): string => {
  const detail =
    part.kind === "proof"
      ? (part.proofDate ?? "Date unknown")
      : size(part.size);
  const name =
    part.kind === "proof" ? (part.proofType ?? part.name) : part.name;
  const label =
    part.file === undefined
      ? markdownText(singleLine(name))
      : link(
          part.kind === "proof" ? name : path.posix.basename(part.file),
          path.posix.relative(directory, part.file)
        );
  const status = part.status === "ok" ? "" : ` · ${part.status}`;
  return `- ${label} · ${detail}${status}`;
};

const partSection = (
  item: ExportedLetter,
  kind: "attachment" | "proof",
  heading: string
): string[] => {
  const parts = item.parts.filter((part) => part.kind === kind);
  const listed = kind === "attachment" ? item.attachmentList : item.proofList;
  const lines = parts.map((part) => partLine(part, item.directory));
  if (listed !== "ok") {
    lines.push("The list is unavailable.");
  }
  return [
    `## ${heading}`,
    "",
    ...(lines.length === 0 ? ["None listed."] : lines),
    "",
  ];
};

export const letterMarkdown = (item: ExportedLetter): string => {
  const { letter, text } = item;
  const caseNumber = singleLine(letter.caseId ?? "") || "Unknown";
  return [
    `# ${markdownText(subject(letter))}`,
    "",
    field("From", party(letter.from)),
    field("To", letter.to.map(party).join(", ") || "Unknown"),
    field("Case number", caseNumber),
    ...dates(letter),
    field("State", state(letter)),
    "",
    "## Message",
    "",
    text === null ? "Letter content is unavailable." : messageText(text),
    "",
    ...partSection(item, "attachment", "Attachments"),
    ...partSection(item, "proof", "Proofs"),
  ].join("\n");
};

const availability = ({ missing }: ExportedLetter): string => {
  const issues = [
    ...(missing.content ? ["letter content"] : []),
    ...(missing.attachmentList ? ["attachment list"] : []),
    ...(missing.proofList ? ["proof list"] : []),
    ...missing.parts.map((part) => `${singleLine(part.name)} (${part.status})`),
  ];
  return issues.length === 0
    ? ""
    : ` · Missing or unverified: ${markdownText(issues.join(", "))}`;
};

const indexEntry = (item: ExportedLetter): string => {
  const { letter } = item;
  const sender =
    singleLine(letter.from.name ?? letter.from.address ?? "") ||
    "Unknown sender";
  const date = letterDate(letter)?.slice(0, 10) ?? "Undated";
  return `- ${date} · ${link(`${sender} - ${subject(letter)}`, `${item.directory}/letter.md`)}${availability(item)}`;
};

export const indexMarkdown = (
  items: ExportedLetter[],
  lastComplete: CompleteSync | null
): string =>
  [
    "# Mailbox export",
    "",
    `Last complete sync: ${lastComplete === null ? "Unavailable" : new Date(lastComplete.at).toISOString()}`,
    "",
    ...(items.length === 0
      ? ["No letters in this copy."]
      : items.map(indexEntry)),
    "",
  ].join("\n");
