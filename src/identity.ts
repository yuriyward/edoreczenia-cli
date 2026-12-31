import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { Cookie } from "./cookies.ts";
import {
  CliError,
  command,
  importCommand,
  statusCommand,
  unavailable,
} from "./errors.ts";
import type { Mailbox } from "./mailbox-gate.ts";
import { exchangeToken } from "./oauth-tokens.ts";
import type { Tokens } from "./oauth-tokens.ts";
import {
  address,
  clients,
  governmentSignIn,
  json,
  number,
  oidcPath,
  origins,
  record,
  string,
} from "./protocol.ts";
import type { Client, JsonObject } from "./protocol.ts";
import type { Portal } from "./transport.ts";

type SignInResult =
  | { kind: "ok"; tokens: Tokens }
  | { kind: "sign_in" | "outage" };

const redirectTarget = (mailbox?: string): URL =>
  new URL(
    mailbox === undefined ? "/" : `/aplikacja/${mailbox}`,
    origins.dashboard
  );

export const redirect = (response: Response, current: URL): URL | undefined => {
  const location = response.headers.get("location");
  if (
    location !== null &&
    [301, 302, 303, 307, 308].includes(response.status)
  ) {
    return new URL(location, current);
  }
  return undefined;
};

export const sameTarget = (url: URL, target: URL): boolean =>
  url.origin === target.origin &&
  url.pathname === target.pathname &&
  !url.username &&
  !url.password &&
  !url.hash;

interface Exchange {
  state: string;
  target: URL;
  verifier: string;
}

export const callbackProblem = (
  callback: URL,
  exchange: Exchange
): string | undefined => {
  if (callback.searchParams.has("error")) {
    return "The authorization callback contains an error.";
  }
  if (callback.searchParams.get("state") !== exchange.state) {
    return "The authorization callback state did not match.";
  }
  const code = callback.searchParams.get("code");
  if (code === null || code === "") {
    return "The authorization callback has no code.";
  }
  return undefined;
};

export const finishSignIn = async (
  portal: Portal,
  client: Client,
  callback: URL,
  exchange: Exchange,
  signal: AbortSignal
): Promise<SignInResult> => {
  const code = callback.searchParams.get("code");
  if (code === null || callbackProblem(callback, exchange) !== undefined) {
    return { kind: "outage" };
  }
  const result = await exchangeToken(
    portal,
    client,
    {
      code,
      code_verifier: exchange.verifier,
      grant_type: "authorization_code",
      redirect_uri: exchange.target.href,
    },
    signal
  );
  return result.kind === "ok" ? result : { kind: "outage" };
};

export const startSignIn = (client: Client, mailbox?: string, qr = false) => {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomUUID();
  const target = redirectTarget(mailbox);
  const url = new URL(`${oidcPath}/auth`, origins[client]);
  url.search = new URLSearchParams({
    client_id: clients[client],
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    nonce: randomUUID(),
    redirect_uri: target.href,
    response_type: "code",
    scope: "openid profile",
    state,
    ...(qr && { kc_idp_hint: "mlpz" }),
    ...(mailbox !== undefined && { login_hint: mailbox }),
  }).toString();
  return { state, target, url, verifier };
};

// oxlint-disable no-await-in-loop -- Each sign-in hop supplies the destination for the next.
const followSignIn = async (
  portal: Portal,
  client: Client,
  cookies: Cookie[],
  signal: AbortSignal,
  mailbox?: string
): Promise<SignInResult> => {
  const exchange = startSignIn(client, mailbox);
  let { url } = exchange;
  for (let hop = 0; hop < 12; hop += 1) {
    const response = await portal.cookieHop(url, cookies, signal);
    const destination = redirect(response, url);
    await response.body?.cancel();
    if (!destination) {
      break;
    }
    if (
      destination.origin === governmentSignIn &&
      !destination.username &&
      !destination.password
    ) {
      return { kind: "sign_in" };
    }
    if (sameTarget(destination, exchange.target)) {
      return await finishSignIn(portal, client, destination, exchange, signal);
    }
    url = destination;
  }
  return { kind: "outage" };
};

// oxlint-enable no-await-in-loop

export const cookieSignIn = async (
  portal: Portal,
  client: Client,
  cookies: Cookie[],
  signal: AbortSignal,
  mailbox?: string
): Promise<SignInResult> => {
  try {
    return await followSignIn(portal, client, cookies, signal, mailbox);
  } catch (error) {
    if (
      error instanceof CliError &&
      !["REQUEST_NOT_ALLOWED", "PORTAL_UNAVAILABLE"].includes(error.code)
    ) {
      throw error;
    }
    return { kind: "outage" };
  }
};

const claims = (access: string): JsonObject => {
  // Read fields from the token endpoint's response for discovery, without locally authenticating a user.
  try {
    return record(
      JSON.parse(Buffer.from(access.split(".")[1], "base64url").toString())
    );
  } catch {
    return {};
  }
};

export const discoverMailbox = async (
  portal: Portal,
  dashboard: Tokens,
  signal: AbortSignal
) => {
  const { person_identifier: personId, auth_time: authTime } = claims(
    dashboard.access
  );
  const identity = string(personId);
  const signedIn = number(authTime);
  if (identity === undefined || !/^\d{11}$/u.test(identity)) {
    throw unavailable(importCommand);
  }
  const response = await portal.discover(dashboard.access, identity, signal);
  const rows = record(await json(response)).eDeliveryAddressData;
  if (response.status !== 200 || !Array.isArray(rows)) {
    throw unavailable(importCommand);
  }
  const contexts = rows.map((row) => record(row).context);
  const personal = rows
    .map(record)
    .filter((row) => row.context === "CitizenEntity");
  if (personal.length !== 1) {
    const mailboxes = contexts.map((context, index) => ({
      context:
        context === "CitizenEntity" || context === "EntrepreneurEntity"
          ? context
          : "Other",
      entry: index + 1,
    }));
    throw new CliError(
      "PERSONAL_MAILBOX_REQUIRED",
      "The account must have exactly one personal mailbox. Check mailbox access in the portal.",
      importCommand,
      1,
      { mailboxes }
    );
  }
  const [entry] = personal;
  if (!address(entry.eDeliveryAddress)) {
    throw unavailable(importCommand);
  }
  const mailbox: Mailbox = {
    address: entry.eDeliveryAddress,
    organizationId: string(entry.organizationEpuapId),
  };
  return {
    hasCompanyMailbox: contexts.includes("EntrepreneurEntity"),
    mailbox,
    signedInAt:
      signedIn !== undefined && signedIn > 0 ? signedIn * 1000 : undefined,
  };
};

export const serverLogout = async (
  portal: Portal,
  tokens: Tokens,
  mailbox: Mailbox,
  cookies: Cookie[],
  signal: AbortSignal
): Promise<boolean> => {
  if (tokens.idToken === undefined) {
    return false;
  }
  try {
    const target = redirectTarget(mailbox.address);
    const state = randomUUID();
    const response = await portal.logout(
      tokens.idToken,
      target,
      state,
      cookies,
      signal
    );
    const destination = redirect(response, new URL(origins.app));
    await response.body?.cancel();
    return (
      !!destination &&
      sameTarget(destination, target) &&
      destination.searchParams.get("state") === state
    );
  } catch {
    return false;
  }
};

export const logoutUnknown = (): CliError =>
  new CliError(
    "LOGOUT_UNCONFIRMED",
    "The local session was cleared. Check the portal in the browser to confirm server sign-out.",
    statusCommand
  );

export const logoutCommand = `${command} auth logout`;
