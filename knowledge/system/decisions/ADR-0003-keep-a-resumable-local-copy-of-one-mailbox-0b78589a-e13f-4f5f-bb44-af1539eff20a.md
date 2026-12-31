---
id: ADR-0003
type: decision
status: accepted
domain: system
title: Keep a resumable local copy of one mailbox
decision_key: mailbox.local-copy
code_paths:
  - src/archive-*.ts
  - src/sync.ts
  - src/open-letter.ts
supersedes: []
superseded_by: null
---

# ADR-0003 — Keep a resumable local copy of one mailbox

## Question

How can the owner use the mailbox offline and tell which content a copy or export actually contains?

## Outcome

Store list metadata, parts, opening attempts, and change events in SQLite. Bind the database to the personal mailbox the first time it is written. Store verified content and each file under an owner-only directory derived from the letter ID. Stream file responses to a temporary file, validate length and integrity, publish the file, then record it in SQLite. A crash before the row commits leaves that part eligible to be copied again. Files referenced by an earlier snapshot remain available to that snapshot while a later sync runs.

For a readable letter, completeness requires saved text, an explicit attachment list and verification of every named attachment. Proofs have their own status because they can arrive later. A sync is complete when stable scans match folder totals. A stable scan with a mismatched count still contributes its entries. A metadata-only unopened letter is a valid sync result. Part issues appear separately from inventory completeness in the sync report and in exports. A later sync retries failed parts and reuses stored unverified files, which keep their status. ZIPs belong to live downloads because the same parts are already stored separately in the copy.

Record changes in the same SQLite transaction as the state they describe. The first complete sync saves the baseline, including waiting letters, with the time and folder totals. Earlier incomplete runs can save metadata and files. Subsequent syncs emit idempotent changes and retain records absent from a later list. The local list, get, search and export commands report freshness from the last complete sync.

Markdown exports organize the snapshot for a reader with an index, a dated folder per letter, and links to available files. The export and live download allocate safe, unique names from untrusted metadata. The archive keeps its existing file names and metadata for offline access. JSON exports retain the structured snapshot and paths to the copied files.

A SQLite lock file outside the mailbox database serializes sync and confirmed opening. Live downloads write directly to their own destination folder. Short transactions on the mailbox database leave committed snapshots available to readers and let a later command resume after process death. ADR-0002 governs when to sync.

## Alternatives

| Alternative | Failure |
| --- | --- |
| Store only portal ZIPs | A later proof makes a stored ZIP stale, and the portal can refuse a large ZIP |
| Commit an entire sync at the end | Interrupting a long sync discards completed progress and delays change records |
| Treat the set of latest listed IDs as the entire local mailbox | A shifting list can omit a letter and cause its local copy to disappear |

## Premises

- A session needs the owner and lasts at most ten hours, while the owner searches old letters at any time.
- The portal keeps proofs for 36 months and removes an unopened letter after 180 days, by the operator's rules.
- One live mailbox was copied completely, and a second run requested no content.

## Revisit if

- A mailbox grows so large that searching the local copy is slow.
- The portal changes how it counts folders, so that totals no longer match the lists.

## Evidence

- EXP-261231-archive-recovery covers interrupted file and row writes, moving pages, late proofs, and offline export.
- EXP-261231-confirmed-open covers an opening request, a pending reply, a stub and an uncertain outcome in the fake portal.
- EXP-261231-folder-counts covers matched totals with incomplete parts, stale counts and unknown folder counts.
