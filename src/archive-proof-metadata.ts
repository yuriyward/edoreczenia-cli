import type { ArchiveDb } from "./archive-db.ts";
import { cachedPart, noteProof } from "./archive-state.ts";
import type { ArchivedLetter, ArchivedPart } from "./archive-types.ts";
import type { Proof } from "./letter-shapes.ts";
import { emptyPart } from "./part-transfer.ts";

const proofWindow = 60 * 24 * 60 * 60 * 1000;
const receiptTypes = new Set(["D.1", "D1", "BP.OX", "BPOX"]);

const storedProofs = (db: ArchiveDb, id: string): ArchivedPart[] =>
  db.parts(id).filter((part) => part.kind === "proof");

export const rememberProofs = (
  db: ArchiveDb,
  id: string,
  proofs: Proof[]
): void => {
  const known = new Map(storedProofs(db, id).map((part) => [part.id, part]));
  for (const proof of proofs) {
    const previous = known.get(proof.id);
    const proofType = proof.type ?? previous?.proofType;
    const proofDate =
      proof.eventDate ?? proof.createDate ?? previous?.proofDate ?? null;
    const details = { name: proofType ?? proof.id, proofDate, proofType };
    if (!previous) {
      const part: ArchivedPart = {
        ...emptyPart("pending"),
        ...details,
        id: proof.id,
        kind: "proof",
      };
      noteProof(db, id, part);
      known.set(proof.id, part);
    } else if (
      previous.proofDate !== proofDate ||
      previous.proofType !== proofType
    ) {
      const part = { ...previous, ...details };
      db.putPart(id, part);
      known.set(proof.id, part);
    }
  }
};

// Older archives lacked dates. One successful metadata refresh can establish which remain unavailable.
export const finishProofDates = (db: ArchiveDb, id: string): void => {
  for (const part of storedProofs(db, id)) {
    if (part.proofDate === undefined) {
      db.putPart(id, { ...part, proofDate: null });
    }
  }
};

export const shouldListProofs = (
  row: ArchivedLetter,
  parts: ArchivedPart[],
  directory: string
): boolean => {
  const { letter, proofCheckedAt, proofList } = row;
  const starts = Date.parse(
    letter.submissionDate ?? letter.timestamp ?? letter.receiptDate ?? ""
  );
  if (
    !Number.isFinite(starts) ||
    proofCheckedAt === null ||
    proofList !== "ok"
  ) {
    return true;
  }
  const ends = starts + proofWindow;
  if (Date.now() <= ends || proofCheckedAt <= ends) {
    return true;
  }
  const proofs = parts.filter((part) => part.kind === "proof");
  return (
    proofs.some(
      (part) => part.proofDate === undefined || !cachedPart(directory, part)
    ) ||
    (letter.folder === "sent" &&
      !proofs.some((part) => receiptTypes.has(part.proofType ?? "")))
  );
};
