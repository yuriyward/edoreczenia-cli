import type { Cookie } from "./cookies.ts";
import { CliError, importCommand, unavailable } from "./errors.ts";
import { cookieSignIn, discoverMailbox } from "./identity.ts";
import type { Tokens } from "./oauth-tokens.ts";
import type { Session } from "./session-store.ts";
import type { Portal } from "./transport.ts";

const maxAge = 10 * 60 * 60 * 1000;

export const requireSignIn = (
  kind: "absent" | "expired" | "refused"
): CliError => {
  const messages = {
    absent: "Import cookies from a fresh sign-in.",
    expired: "The sign-in reached its maximum lifetime.",
    refused: "The token and cookie endpoints both refused the session.",
  };
  return new CliError(
    kind === "absent" ? "SESSION_REQUIRED" : "SESSION_ENDED",
    messages[kind],
    importCommand
  );
};

export const cookiesRefused = (): CliError =>
  new CliError(
    "COOKIES_REFUSED",
    "The saved cookies led back to government sign-in.",
    importCommand
  );

export const completeSignIn = async (
  portal: Portal,
  dashboard: Tokens,
  cookies: Cookie[],
  started: number,
  cookieExpiry: number,
  signal: AbortSignal
): Promise<Session> => {
  const selected = await discoverMailbox(portal, dashboard, signal);
  const app = await cookieSignIn(
    portal,
    "app",
    cookies,
    signal,
    selected.mailbox.address
  );
  if (app.kind === "sign_in") {
    throw cookiesRefused();
  }
  if (app.kind !== "ok") {
    throw unavailable(importCommand);
  }
  const signedInAt = Math.min(
    started,
    selected.signedInAt ??
      (Number.isFinite(cookieExpiry) ? cookieExpiry - maxAge : started)
  );
  const endsAt = Math.min(signedInAt + maxAge, cookieExpiry);
  if (endsAt <= Date.now()) {
    throw requireSignIn("expired");
  }
  return {
    cookies,
    endsAt,
    hasCompanyMailbox: selected.hasCompanyMailbox,
    lastRenewalAt: null,
    mailbox: selected.mailbox,
    signedInAt,
    tokens: app.tokens,
  };
};
