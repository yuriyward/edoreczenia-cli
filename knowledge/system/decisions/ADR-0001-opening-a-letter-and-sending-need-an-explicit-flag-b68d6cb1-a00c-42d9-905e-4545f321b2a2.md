---
id: ADR-0001
type: decision
status: accepted
domain: system
title: Opening a letter and sending need an explicit flag
# area.name, e.g. dispatch.queue. One accepted decision per key; replacing one needs `supersedes`.
decision_key: consent.flag
code_paths:
  - src/**
supersedes: []
superseded_by: null
---

# ADR-0001 — Opening a letter and sending need an explicit flag

## Question

How does the tool keep an agent from opening or sending a letter the owner did not agree to?

## Outcome

`letters open` and `drafts send` refuse to run without `--user-confirmed`. The flag is the agent's statement that the owner agreed to open this letter, by itself or as one of several or all unopened letters, or approved this exact text and recipient, in the current conversation. The tool checks only that the flag is there. No other command can request the content of an unopened letter: every request must be on a closed list, and content requests need proof that the letter is already opened. The tool never repeats an open or a send by itself.

## Alternatives

| Alternative | Why it lost |
| --- | --- |
| No command that opens letters | The owner wants to say "open it" and have the agent read the letter |
| A second confirmation or a code of the exact content | The agent would supply it as easily as the flag, so it adds steps and no protection |
| A list of forbidden requests | The back end treats a missing `format` as a full read, so a forgotten case would open a letter |

## Premises

- Opening confirms delivery to the sender, can start a legal deadline and cannot be undone. A sent letter cannot be withdrawn.
- The tool cannot see the conversation where the owner agreed. An agent can pass the flag by mistake; this risk is accepted.
- Only the list says whether a letter is opened. A letter deemed delivered after 14 days can still be unopened.

## Revisit if

- A letter is opened or sent without the owner's agreement.
- A list request turns out to change a letter's state.

## Evidence

- Official API contract 3.0.8: reading a message defaults to `full`, and one call takes up to 50 ids.
- No unopened letter was available on 2026-12-31, so the protection is proven only against an invented portal.
