---
id: ADR-0004
type: decision
status: accepted
domain: system
title: Scope QR sign-in to the government chain
decision_key: auth.qr-route
code_paths:
  - src/qr-*.ts
  - src/session-sign-in.ts
  - src/transport.ts
supersedes: []
superseded_by: null
---

# ADR-0004 — Scope QR sign-in to the government chain

## Question

How can a person sign in with mObywatel from a piped CLI while the current session continues to serve mailbox commands?

## Outcome

Give QR login a separate request list for the e-Doręczenia, ePUAP, login.gov.pl and mObywatel sign-in steps. Match each target by scheme, host, method and path, and check fixed form fields. Accept the status artifact only for the login.gov.pl SAML consumer at `/login/SingleSignOnClientService`. Use parsed HTML to submit hidden forms and recognize ePUAP choices. Select a single explicit personal option or let the caller use an ID based on the displayed label in a fresh run. Import and renewal retain their existing stop at government sign-in.

Keep QR cookies in a separate in-memory jar. After the code exchange and personal mailbox selection, use the same session assembly as import. Save the portal cookies and app tokens through the existing SQLite write transaction and advance the generation. Verify the starting generation at commit so a concurrent logout or sign-in wins. This keeps the write lock free while the owner scans.

Publish the picture as a new mode-0600 file and rename replacements into place. Reconnect the status channel to the current code until its rotation deadline. Allow the configured proxy to carry both the HTTP calls and the WebSocket upgrade. Require Bun 1.4.4 or newer for proxied QR login. Keep credentials and response bodies out of diagnostics.

## Alternatives

| Alternative | Failure |
| --- | --- |
| Share government routes with cookie renewal | A renewal could follow a fresh government sign-in instead of recognizing that the saved session was refused. |
| Lock the session for the entire scan | A person taking several minutes to confirm could prevent renewal of the working session. |
| Reuse the first form or first account option | A text-entry page could receive an unintended submission, or the tool could choose a company context. |
| Rely on Bun HTTP proxy options for WebSocket upgrades | Bun 1.4.4 followed `NO_PROXY=*` for WebSocket even with an explicit proxy and the HTTP bypass override. |

## Premises

- The portal supplies the picture. The app supplies confirmation over SockJS/STOMP.
- The estimated lifetime is five minutes. The CLI rotates ten seconds early to allow the caller to show the replacement image.
- The owner confirms the sign-in in the app. A successful confirmation precedes mailbox selection and session storage.

## Revisit if

- Live scans show a different code lifetime, error payload or return form.
- The ePUAP choice labels change across runs or fail to distinguish different options.
- Bun adds an effective WebSocket option for overriding `NO_PROXY`.

## Evidence

- EXP-261231-qr-plain-http recorded QR endpoint reachability.
- EXP-261231-qr-sign-in recorded the live pre-scan chain and synthetic scans, choices, proxy routing and session preservation.
