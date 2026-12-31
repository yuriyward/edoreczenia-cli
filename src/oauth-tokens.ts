import { CliError } from "./errors.ts";
import { clients, json, number, record, string } from "./protocol.ts";
import type { Client, JsonObject } from "./protocol.ts";
import type { Portal } from "./transport.ts";

export interface Tokens {
  access: string;
  refresh?: string;
  idToken?: string;
  accessEndsAt: number;
}

type TokenResult =
  | { kind: "ok"; tokens: Tokens }
  | { kind: "invalid_grant" | "outage" };
const expiry = (seconds: number | undefined): number | undefined =>
  seconds !== undefined && seconds > 0
    ? Date.now() + seconds * 1000
    : undefined;

const tokensFrom = (
  value: JsonObject,
  previous?: Tokens
): Tokens | undefined => {
  const access = string(value.access_token);
  const accessEndsAt = expiry(number(value.expires_in));
  if (access === undefined || accessEndsAt === undefined) {
    return undefined;
  }
  return {
    access,
    accessEndsAt,
    idToken: string(value.id_token) ?? previous?.idToken,
    refresh: string(value.refresh_token) ?? previous?.refresh,
  };
};

export const exchangeToken = async (
  portal: Portal,
  client: Client,
  fields: Record<string, string>,
  signal: AbortSignal,
  previous?: Tokens
): Promise<TokenResult> => {
  try {
    const response = await portal.token(
      client,
      new URLSearchParams({ client_id: clients[client], ...fields }),
      signal
    );
    const body = record(await json(response));
    const tokens =
      response.status === 200 ? tokensFrom(body, previous) : undefined;
    if (tokens) {
      return { kind: "ok", tokens };
    }
    if (
      (response.status === 400 || response.status === 401) &&
      response.headers
        .get("content-type")
        ?.split(";")[0]
        .trim()
        .toLowerCase() === "application/json" &&
      body.error === "invalid_grant"
    ) {
      return { kind: "invalid_grant" };
    }
  } catch (error) {
    if (!(error instanceof CliError) || error.code !== "PORTAL_UNAVAILABLE") {
      throw error;
    }
  }
  return { kind: "outage" };
};

export const refresh = async (
  portal: Portal,
  tokens: Tokens,
  signal: AbortSignal
): Promise<TokenResult> => {
  if (tokens.refresh === undefined) {
    return { kind: "outage" };
  }
  return await exchangeToken(
    portal,
    "app",
    {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh,
      scope: "openid profile",
    },
    signal,
    tokens
  );
};
