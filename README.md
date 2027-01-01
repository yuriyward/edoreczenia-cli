# edoreczenia-cli

A command-line client for a private [e-Doręczenia](https://www.gov.pl/web/e-doreczenia) mailbox, Poland's registered electronic delivery, built for AI agents: JSON on stdout, diagnostics on stderr. It copies the mailbox to your disk, so an agent can search and read official letters without a new sign-in. It opens a letter only when the caller passes `--user-confirmed`.

This is an unofficial tool. It uses the same back end as the official site, which has no public interface for private mailboxes and can change without notice. Company and public-office mailboxes are not supported.

## Why opening needs a flag

Opening a letter confirms delivery to the sender and can start a legal deadline. It cannot be undone. So `sync`, `list`, `get`, `search`, `export` and `download` never ask the portal for the content of an unopened letter: they show who sent it, the subject and the dates. Only `letters open <id> --user-confirmed` opens one. If you told the agent to open several letters or all of them, it runs the command once for each.

The tool cannot check that you agreed. The flag is the agent's statement that you did.

## Install

Requires [Bun](https://bun.sh).

```sh
bun install
bun run src/cli.ts --help
```

## Sign in

You sign in yourself. The tool never sees your password or code.

With the mObywatel app, scan a QR code and confirm. Use a new picture path in a private folder.

```sh
bun run src/cli.ts auth login --qr /path/to/private/sign-in.png
```

The command streams JSON events and saves the session on `signed_in`. Use the latest picture or deep link while the command is waiting. Add `--choose -` to answer an account choice over stdin in the same run. The picture is removed when the command ends. [QR sign-in usage](docs/usage.md#qr-sign-in-with-mobywatel)

With any other method the portal offers, sign in with a browser, then export the portal's cookies and import them.

```sh
bun run src/cli.ts auth import --cookies /path/to/private-cookies.json
bun run src/cli.ts auth keep
```

The cookies must be read on the sign-in path `/auth/realms/EDOR/` before the browser closes: see [importing a sign-in](docs/usage.md#importing-a-sign-in). A session lasts at most ten hours, and thirty minutes without `auth keep` or another command that uses the portal.

## Use

```sh
bun run src/cli.ts sync                                # copy or update the mailbox
bun run src/cli.ts letters list                        # from the local copy
bun run src/cli.ts letters search "decyzja"
bun run src/cli.ts letters get <id>
bun run src/cli.ts letters export --to ./letters       # a folder per letter, with PDFs and an index
bun run src/cli.ts letters open <id> --user-confirmed  # has legal effect
```

[Usage in detail](docs/usage.md) covers sessions, completeness, downloads and a proxy.

## Good to know

- The portal can refuse connections from outside Poland. `--proxy` or `EDORECZENIA_PROXY` routes live requests through a proxy, including the QR status channel.
- The local copy and the session are private files without encryption (0700 and 0600). Protect the account they belong to.
- Drafts and sending are planned. Opening a letter and completing a QR sign-in have been tested against a synthetic portal. [Current state](docs/kb/START.md)

## Credits

Written from scratch. [DomeQdev/eDoreczenia](https://github.com/DomeQdev/eDoreczenia) and [zipos/eDoreczenia](https://github.com/zipos/eDoreczenia) showed how the portal behaves.

## License

[AGPL-3.0-or-later](LICENSE)

## About this repository

This repository is the public part of a private agent harness. It carries the product intent, decisions and code; the tooling that writes, checks and reviews them stays private, so the method can be used here without disclosing private data. Agent configuration such as `CLAUDE.md`, `.claude/`, hooks and CI workflows is left out on purpose; please do not open pull requests adding it.
