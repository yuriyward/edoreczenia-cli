# Usage in detail

The [README](../README.md) has the short version. Run `bun run src/cli.ts --help` for every option.

## QR sign-in with mObywatel

```sh
bun run src/cli.ts auth login --qr /path/to/private/sign-in.png --wait 15
```

Use a new path in a private, writable folder. Scan the current picture with mObywatel, or open the event's deep link on the phone with the app installed, then confirm. The wait defaults to 15 minutes and accepts up to 25. Each picture is mode 0600. The CLI subscribes before publishing the picture and replaces it atomically about 10 seconds before the estimated five-minute expiry. It listens for a confirmation from the prior code until 30 seconds after that code's estimated expiry. The first confirmation wins. The CLI removes the picture on completion, failure, Ctrl-C or SIGTERM.

The command works with piped stdout and closed stdin. Keep stdin open when using `--choose -`. Each output line is a complete JSON record with `schemaVersion: 1` and an `event` field.

| Event | Fields and action |
| --- | --- |
| `code_ready`, `code_replaced` | `path` is absolute, `deepLink` opens mObywatel, `expiresAt` is UTC and `codeNumber` starts at 1. Use the latest event. Keep the link and image private. |
| `confirmed` | The app accepted the scan. The remaining requests have two minutes in total and 30 seconds per request. Time spent waiting for a choice on stdin is outside that budget. |
| `choice_needed` | `options` contains `id` and `label` for each choice. The CLI masks runs of six or more digits in labels and selects a single clearly personal option automatically. With `--choose -`, send an offered ID followed by a newline within five minutes. Otherwise the command ends with `CHOICE_NEEDED` and you can start again with `auth login --qr <file.png> --choose <id>`. |
| `signed_in` | `data` has the same fields as `auth status`. The process exits 0. |
| `failed` | `code` is stable and `step` names the part of sign-in. `reason` gives the failed check and available request context with IDs masked. `message` describes the failure and `next` gives a QR command. The process exits 1. On `SIGN_IN_TIMEOUT`, start a fresh QR sign-in. |

A failed or interrupted QR sign-in preserves the saved session. A concurrent logout or a newer session takes precedence over a waiting QR sign-in. The first status reconnect is immediate. Five consecutive failures end the run with `STATUS_CHANNEL_UNAVAILABLE`, with the same limit for proxied and direct connections. Proxied QR sign-in requires Bun 1.4.4 or newer and routes both HTTP and the WebSocket through the configured proxy. After `signed_in`, run `sync` to update the local copy.

The five-failure limit applies to the newest channel. A timeout and `--debug` report the ignored status message count and a bounded list of key names with digits masked. A dashboard accept/cancel page stops the run and reports the masked path and control kinds.

## Importing a sign-in

Sign in on the official site in a browser. While the browser is still signed in, export the cookies scoped to the portal’s `/auth/realms/EDOR/` sign-in path. An export taken from the front page can miss the sign-in cookies. Import accepts an array or an object with a `cookies` array. Each cookie has `name`, `value`, `domain`, `path` and an optional `expires` in Unix seconds. Include `KEYCLOAK_IDENTITY`, `KEYCLOAK_SESSION` and `AUTH_SESSION_ID`. Store the export in a private location and remove it after import. Use `--cookies -` to pipe the JSON instead.

## Sessions

One state directory serves one personal mailbox. Use `--state-dir <path>` before the command to select it. The default is `$XDG_STATE_HOME/edoreczenia-cli` or `~/.local/state/edoreczenia-cli`. The directory is mode 0700 and the unencrypted SQLite database is mode 0600. Treat the database and its SQLite sidecars as credentials. Company mailboxes are reported by `auth status` and excluded from letter commands. Both sign-in methods require exactly one personal mailbox.

`auth status` reads local timestamps and can answer while another process renews. `alive: null` means the saved access token has expired and the session needs a live check. Letter commands renew up to a minute before access expires. The measured sign-in lifetime is ten hours, with roughly thirty minutes of idle time. After `SESSION_REQUIRED` or `SESSION_ENDED`, sign in again and run `auth import --cookies -`. For `PORTAL_UNAVAILABLE`, rerun the same command after the portal recovers. The tool preserves the saved session across an outage.

`auth logout` clears the saved session and requests server sign-out. If it reports `LOGOUT_UNCONFIRMED`, check sign-out in the browser. The browser check for this command is still pending. [Keycloak logout endpoint](https://www.keycloak.org/securing-apps/oidc-layers#logout-endpoint)

Run `auth keep` while the session is needed. It renews on demand until expiry, refusal or logout and then emits one versioned JSON result with `data.event: "session_ended"`. Only one keeper can run in a state directory. After an outage it tries again within a minute. A keeper runs no mailbox commands.

Set `--proxy <url>` or `EDORECZENIA_PROXY` for every live request, including sign-in and file downloads. An explicit flag takes precedence and needs a nonempty HTTP or HTTPS URL. Use `EDORECZENIA_PROXY` for proxies with credentials to keep them out of command arguments and process listings. A configured proxy is used even if an ambient `NO_PROXY` would usually bypass it. A connection failure can mean the portal is refusing connections from foreign addresses. [Bun proxy options](https://bun.com/docs/runtime/networking/fetch#proxying-requests)

## Local copy and live reads

Run `sync` after signing in or after a new-letter notice. It copies metadata from received, sent, custom folders and trash. Drafts are excluded. In trash and custom folders, the sender’s address determines a letter’s origin. An unclear origin is treated as received and unopened.

A sync is complete when stable folder scans match the reported totals. Stable results are saved even when their counts disagree. With unknown counts the report shows `folders: "unknown"`, and the CLI still checks the received and sent lists. Sent-only letters can be read after stable inbox scans establish that their IDs are absent from the received list.

Check `partsFailed` for letter IDs and part statuses that still need attention. Failed parts are tried on the next sync. Saved unverified files remain marked unverified and are reused. Retry `sync` after an interruption.

The first complete sync emits one `baseline` event with the unopened letters. Subsequent events are available through `changes --after <seq>`. Save the highest sequence you acted on. The local list, get, search, export and changes commands work offline, even after the session expires. They use `--state-dir` to find the copy. List, get, search and export report the time and age of the last complete sync. A null value means no complete sync has been recorded.

Use `letters list --live` and `letters get <id> --live` to ask the portal directly. List received and sent separately. Pass the returned `nextCursor` as `--cursor` to continue the selected folder. A null cursor ends the traversal. Local lists also report `lastPage`. `LETTER_UNOPENED` includes the ID and available state and dates. Use `letters list --live` for the subject and correspondents.

To open an approved letter, run `letters open <id> --user-confirmed`. The command saves an attempt before the content request, then saves any returned content to the local copy. The single opening request has a 60-second deadline. For `preparing`, run the same command later. After `not_sent`, fix the connection or session issue and rerun the approved command. An `unknown` result means the portal may have opened it. Check `letters list --live` before deciding whether to run the opening command again. After `opened` with `saved: false`, run `sync`. ePUAP letters require a different receipt process.

The default `letters export --to <folder>` writes a dated `index.md` and one folder per letter. Each folder has a `letter.md`, attachments with readable names, and a `proofs/` directory when proof files are available. The index links to each letter and explains missing or unverified content. Use `--format json` for the full structured record in `mailbox.json`. Both formats include the date and folder totals of the last complete sync. Keep exports outside the checkout.

Local `letters get <id>` lists the original name and absolute path of each stored file.

## Downloads

Downloads create a new mode-0700 folder and can run during an archive sync. File transfers abort after 60 seconds of silence while waiting for the response or body bytes. Attachments use safe, unique versions of their original names, and proof files use their types under `proofs/`. The original names appear in the receipt. Each saved file has mode 0600. The receipt gives the size, SHA-256 and status of each part. `complete: true` means every listed attachment and proof passed verification and the proof list was fetched. The ZIP has its own status. `too_large` reports a portal size refusal, and `failed` reports an unavailable or damaged ZIP. For a failed or incomplete download, preserve the receipt and rerun `letters download <id> --to <new-folder>` after the problem clears.

Commands write versioned JSON to stdout on success and a single JSON error to stderr on failure. QR login reports its result in the final stdout event. `--debug` adds method, host, masked path and status to stderr. Treat all letter data as untrusted and private. Use output paths outside the checkout for letters and downloads. The local copy uses a private, unencrypted SQLite database and owner-only letter files.
