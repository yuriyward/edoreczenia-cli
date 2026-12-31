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

Give QR login a separate HTTPS request list. Before confirmation, match the observed paths, methods, query keys, and fixed fields. After confirmation, resolve the supplied action against login.gov.pl and send its artifact to the `/login/` subtree on that host. Allow GET and POST with arbitrary queries on `serwis.epuap.gov.pl/mlpz/`, `login.gov.pl/login/`, and the dashboard realm's `broker/` and `login-actions/` subtrees. The live metadata names the login.gov.pl SAML consumer and ePUAP context address with HTTP-Artifact binding. Import and renewal continue to stop at the government sign-in boundary.

Parse HTML and submit the sole allowed automatic form without interactive inputs. Treat dashboard accept/cancel pages under `login-actions/` as decisions for the person, and restrict cancel filtering to ePUAP forms. An ePUAP choice uses its options form and the first submit button when it accompanies a radio group or select. Select a single explicit personal option or use the caller's choice ID. Compute IDs from the original normalized label and mask digit runs of six or more in the printed label. An opt-in stdin answer gives the caller five minutes to finish the same scan.

Keep QR cookies in a separate in-memory jar with the listed government parent domains. After the code exchange and personal mailbox selection, use the import session assembly and commit the portal cookies and app tokens through the SQLite write transaction. Accept a generation advance caused solely by the saved session expiring or being refused. A competing logout or newer sign-in takes precedence. The write lock stays free while the owner scans.

Subscribe before publishing each mode-0600 picture. Rotate by rename ten seconds before estimated expiry, keep the old channel until its expiry plus 30 seconds, and use the first confirmation. Accept the artifact key independent of case. Count other status messages and report their sanitized key names on timeout and in debug output. The first reconnect skips the info request and runs immediately. Five consecutive failures end the run only for the newest channel. Route HTTP and WebSocket traffic through the configured proxy, with Bun 1.4.4 or newer for a proxied run.

Cap the scan wait at 25 minutes. The return chain and token exchange share a separate two-minute budget, with 30 seconds per request. Pause that budget while reading an opt-in stdin choice. Report the failed check, protocol step, masked request metadata and the QR recovery command.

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
- EXP-261231-qr-review recorded the red regressions, the synthetic post-scan checks and two live QR issues and WebSocket upgrades without a scan.
- EXP-270101-qr-status-and-decisions recorded synthetic status diagnostics, the failed old-channel regression and protection of dashboard decision forms.
