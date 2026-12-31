import type { Listed } from "./letter-shapes.ts";
import type { FolderReport } from "./mailbox-lists.ts";
import type { PartReceipt } from "./part-transfer.ts";

export type Letter = Listed["data"];
export type PartKind = "text" | "attachment" | "proof";

export interface ArchivedLetter {
  letter: Letter;
  folders: string[];
  attachmentList: "pending" | "ok" | "failed";
  proofList: "pending" | "ok" | "failed";
  proofCheckedAt: number | null;
}

export interface ArchivedPart extends PartReceipt {
  kind: PartKind;
  id: string;
  name: string;
  source?: string;
  contentType?: string;
  proofDate?: string | null;
  proofType?: string;
}

export interface CompleteSync {
  at: number;
  folders: FolderReport[];
}

export interface ChangeData {
  type:
    | "baseline"
    | "new_letter"
    | "state_changed"
    | "new_proof"
    | "deemed_delivered_soon";
  at: number;
  id?: string;
  field?: string;
  before?: string | boolean | null;
  after?: string | boolean | null;
  unopened?: Letter[];
  totals?: { archived: number; folders: FolderReport[] };
  proofId?: string;
  daysToReceive?: number;
}

export interface OpeningAttempt {
  at: number;
  result: "attempted" | "opened" | "preparing" | "unknown" | "not_sent";
}

export interface ArchiveSnapshot {
  letters: ArchivedLetter[];
  parts: Map<string, ArchivedPart[]>;
  lastComplete: CompleteSync | null;
}
