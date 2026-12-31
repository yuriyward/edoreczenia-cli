---
id: ADR-0002
type: decision
status: accepted
domain: system
title: Product scope and boundaries
# area.name, e.g. dispatch.queue. One accepted decision per key; replacing one needs `supersedes`.
decision_key: product.scope
code_paths:
  - src/**
supersedes: []
superseded_by: null
---

# ADR-0002 — Product scope and boundaries

## Question

What does the tool cover, and how does it reach a private mailbox that has no official programming interface?

## Outcome

One command-line client for one private mailbox. It talks to the same back end as the official site, with a session the owner started. It copies the mailbox to disk, so search and reading work without a session. It does not watch for new letters: the operator e-mails the owner, and the caller signs in and runs `sync` after that. Trash, moving, deleting, labels, rules, permissions, address changes and subscriptions are not implemented.

## Alternatives

| Alternative | Why it lost |
| --- | --- |
| The official API | It needs a registered system with a certificate, which private mailboxes cannot add |
| Building on an existing unofficial client | Those we read can open many letters in one call, and their protection against opening can be switched off |
| A process that polls all day | A session ends 10 hours after sign-in and cannot be extended, so the owner would sign in every day for a mailbox that gets a few letters a year |
| Callback subscriptions | The operator's rules stop e-mail notices for a subscriber |

## Premises

- A session lives exactly 10 hours from sign-in and dies after 30 minutes without renewal (EXP-261231-session-length, EXP-261231-idle-session).
- The operator sends an e-mail when a letter arrives. One notice was matched to a letter; it came 19 minutes after submission.
- The back end is not documented for this use and can change without notice.

## Revisit if

- Private mailboxes get an official interface.
- E-mail notices turn out to be missing or late.
- Session length changes.

## Evidence

- Live check of 2026-12-31 on a private mailbox: sign-in, list, one opened letter, attachment, proofs and archive.
- `docs/kb/experiments.jsonl` holds the measurements.
