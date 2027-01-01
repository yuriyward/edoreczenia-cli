# Current state

## What works

- The CLI was checked on a private mailbox on 2026-12-31. Import, status and live listing worked. The first sync copied every letter and proof with no failed part. The second sync made no content request and recorded no change. Offline list, get, search and export worked. A live download reported every part and the ZIP `ok`. Errors matched their expected outcomes. See EXP-261231-live-mailbox.
- The live `POST numberMessages` response was an array with `INBOX`, `SENT`, `OUTBOX` and `TRASH`. The counters matched the lists. See EXP-261231-live-portal-shapes.
- `auth import` completes the cookie sign-in flow, discovers personal mailbox access and saves one session. Concurrent commands share a renewal. A killed writer releases the lock, and logout clears the session even when server sign-out cannot be confirmed. See EXP-261231-slice1-session.
- `auth login --qr` reached the live QR endpoint, upgraded the status WebSocket and removed its picture on timeout. A fake SockJS/STOMP server confirmed scans, rotated codes before expiry, reconnected dropped channels and exercised personal and ambiguous choices. A failed or interrupted sign-in preserved the saved session. See EXP-261231-qr-sign-in.
- A controlled-clock run against the live service published two QR pictures after two status WebSocket upgrades and removed the picture on interruption. The fake portal completed sign-in from the first topic during its grace period and accepted an account choice on stdin in the same run. See EXP-261231-qr-review.
- `letters list --live` pages through received or sent metadata. Get and download obtain read permission from the current run’s lists. The fake portal saw zero content requests for unopened, unknown, deemed-delivered and stub entries, including an ID also appearing in Sent. See EXP-261231-slice1-gate.
- Downloads validate attachment size and SHA3-512, proof files and ZIP entry checksums. Missing or unverified parts and an unavailable proof list yield an incomplete receipt. See EXP-261231-slice1-download.
- Both attachment addresses returned identical bytes live, so downloads use the portal’s GET route and the gate has one attachment route to enforce.
- Earlier live measurements establish five-minute access tokens, roughly thirty minutes of idle time and a ten-hour sign-in cap. See EXP-261231-session-length and EXP-261231-idle-session.

- `auth keep` renews one saved session and emits a versioned `session_ended` result on expiry, refusal or logout. A live run held a session for the full ten hours and reported its end once. See EXP-270101-keeper-ten-hours. A local proxy test routed sign-in, lists and attachments through the configured proxy, then refused the connection when the proxy stopped. See EXP-261231-keep-proxy.
- `sync` copies stable live metadata and streams content parts to disk. Offline list, get, search, changes and export can use the copy after sign-out. See EXP-261231-archive-recovery.
- `letters open <id> --user-confirmed` saves the attempt before the request. The request has a 60-second deadline. A confirmed opening whose renewal or connection failed before dispatch is recorded as `not_sent`. A dropped connection after dispatch remains `unknown` unless the list confirms opening. See EXP-261231-confirmed-open and EXP-261231-opening-transport.

- The Markdown export and live download use readable filenames. A fake-portal run opened the links in the Markdown index and checked duplicate Polish names, an unsafe attachment name, long and empty subjects, and offline absolute paths to stored files. See EXP-261231-readable-output.

## Known pitfalls

- A live read of one letter returned a one-item array. The earlier parser expected a bare object and refused the response. It now unwraps a single item and verifies the returned letter ID. The fake portal exercises the array shape. See EXP-261231-live-portal-shapes.
- A server outside Poland was refused for hours. About 40 Polish networks passed. Addresses from one Warsaw hosting provider were also refused. A proxy’s country alone does not establish that the portal will accept its network. See EXP-261231-live-network-access.
- A cookie export from the front page omitted the sign-in cookies because their scope was the sign-in path. Export while still signed in and import from the scoped cookie list.
- With `NO_PROXY=*`, Bun's WebSocket went directly to the synthetic sign-in server even with an explicit proxy and `respectNoProxy: false`. Clearing the bypass variables during upgrade construction routed the WebSocket through the configured proxy. A proxy that denied the tunnel produced a failed event. See EXP-261231-qr-sign-in.
- A synthetic session that ended during a scan previously advanced its generation and blocked installation of the confirmed session. A synthetic confirmation during rotation was also lost because the first status channel had closed. Both cases now finish sign-in. The return-chain tests show the failed check with a masked target when a portal response cannot be followed. See EXP-261231-qr-review.
- A timeout renewing the session for a list call left the saved session intact in the fake portal test. An `invalid_grant` plus a redirect to government sign-in ended it. A maintenance page alone did not establish refusal. See EXP-261231-slice1-session.
- A paginated inbox can change between requests. The mailbox client requires stable inbox membership across scans before granting sent-only access. The portal’s lists may still lag, and unopened letters have only been exercised on the fake portal. See EXP-261231-slice1-gate.
- For synthetic letter `sample-02`, the download kept an incomplete receipt after the portal returned a shorter attachment than its declared size. A corrupt ZIP failed its CRC check while the independently verified parts stayed complete. See EXP-261231-slice1-download.

- When folder counts used an unknown shape, the fake portal still supplied received and sent results. The sync retained those results and reported `folders: "unknown"` and `complete: false`. Sent-only letters remained readable after stable scans ruled out a received copy in the inbox. With a stale folder total, the sync retained the stable scan and reported the mismatch. Built-in folder discovery and totals matched on the live mailbox. Custom labels were exercised on the fake portal. See EXP-261231-folder-counts.
- A well-formed HTML proof response could previously be accepted as XML. The CLI now rejects both an HTML media type and an `html` root. A full letter response without an attachment list records a failed list rather than an empty one.
- A streamed attachment previously expired at a fixed deadline despite making progress. Through the real transport, the progressing fake response now finishes past the test deadline and the stalled response aborts. The production idle limit is 60 seconds. See EXP-261231-file-idle.
- A part failure previously delayed the baseline even when the folder totals matched. Matching totals now advance changes. `partsFailed` and exports report failed and unverified parts separately. Subsequent syncs reused the stored unverified file and retried the failed attachment. See EXP-261231-folder-counts.
- The 180-day disappearance warning awaits a live date-field measurement. The deemed-delivery warning uses the portal's reported days remaining and a two-day threshold.

## Decisions

- [ADR-0001](../../knowledge/system/decisions/ADR-0001-opening-a-letter-and-sending-need-an-explicit-flag-b68d6cb1-a00c-42d9-905e-4545f321b2a2.md) governs explicit consent and the closed transport gate.
- [ADR-0002](../../knowledge/system/decisions/ADR-0002-product-scope-and-boundaries-418d006b-9da5-4f7e-8d0b-6fd2d17ea9ac.md) governs the personal mailbox and portal integration.
- [ADR-0003](../../knowledge/system/decisions/ADR-0003-keep-a-resumable-local-copy-of-one-mailbox-0b78589a-e13f-4f5f-bb44-af1539eff20a.md) governs archive storage, completeness and recovery.
- [ADR-0004](../../knowledge/system/decisions/ADR-0004-scope-qr-sign-in-to-the-government-chain.md) governs the QR-only route and session installation.
