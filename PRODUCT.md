# edoreczenia-cli

**Job:** "When an official letter arrives in my e-Doręczenia mailbox, I want an AI agent to tell me, find, read and save it and prepare the reply, so that nothing official is missed and nothing with legal effect happens without my word."

## Users

| Who | Uses it to |
| --- | --- |
| An AI agent acting for the owner of a private mailbox | Copy the mailbox to disk, search it without a sign-in, read opened letters, save attachments and proofs, open a letter or send a reply after the owner agreed |
| The mailbox owner | Sign in when a new letter arrives, then decide what is opened and sent |

Not for company or public-office mailboxes: those have an official API that uses a certificate.

## Never

- **N1** Request the content of an unopened letter, its attachments, proofs or archive included, outside `letters open --user-confirmed` (ADR-0001). Opening confirms delivery to the sender and can start a legal deadline.
- **N2** Send a letter without `--user-confirmed`, or repeat a send or an open by itself when the outcome is unclear (ADR-0001).
- **N3** Ask for, read, fill or store a bank or government sign-in password or code.
- **N4** Print or log tokens, cookies, QR data, personal identification numbers or letter text in errors and traces.
- **N5** Contact any service except the e-Doręczenia portal, its file service and the government sign-in chain.
- **N6** Commit session data, letters or anything derived from them. Tests and examples use invented data.
