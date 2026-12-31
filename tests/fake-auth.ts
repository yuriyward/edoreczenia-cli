import { createHash } from "node:crypto";

import {
  clients,
  discoveryPath,
  governmentSignIn,
  oidcPath,
  origins,
  realmPath,
  record,
} from "../src/protocol.ts";
import { sample } from "./sample.ts";

export type RefreshFault =
  | "invalid_grant"
  | "503"
  | "429"
  | "maintenance"
  | "timeout";

export interface AuthScenario {
  company: boolean;
  personal: number;
  accessSeconds: number;
  refreshFault?: RefreshFault;
  refreshHold?: Promise<void>;
  discoveryHold?: Promise<void>;
  cookieRefused: boolean;
  cookieFault?: boolean;
  logoutRefused: boolean;
  refreshes: number;
  logoutCalls: number;
}

const authPath = `${oidcPath}/auth`;
const broker = `${realmPath}/broker/keycloak-oidc`;
const challenge = (value: string) =>
  createHash("sha256").update(value).digest("base64url");
const maintenance = () =>
  new Response(`<html>${sample.text}</html>`, {
    headers: { "Content-Type": "text/html" },
  });

interface Code {
  client: string;
  challenge: string;
  target: string;
}

const refreshResult = async (
  request: Request,
  scenario: AuthScenario,
  client: string | null,
  params: URLSearchParams
): Promise<Response | undefined> => {
  if (
    client !== clients.app ||
    params.get("refresh_token") !== sample.refresh
  ) {
    return new Response(null, { status: 400 });
  }
  scenario.refreshes += 1;
  await scenario.refreshHold;
  const fault = scenario.refreshFault;
  if (fault === "timeout") {
    const stopped = Promise.withResolvers<undefined>();
    request.signal.addEventListener(
      "abort",
      () => {
        stopped.resolve();
      },
      { once: true }
    );
    await stopped.promise;
  }
  if (fault === "maintenance" || fault === "timeout") {
    return maintenance();
  }
  if (fault === "invalid_grant") {
    return Response.json(
      { error: "invalid_grant", error_description: sample.text },
      { status: 400 }
    );
  }
  if (fault) {
    return Response.json({ error: "invalid_grant" }, { status: Number(fault) });
  }
  return undefined;
};

const discover = async (
  request: Request,
  scenario: AuthScenario
): Promise<Response> => {
  await scenario.discoveryHold;
  const body = record(await request.json());
  if (body.idType !== "PESEL" || body.idValue !== sample.person) {
    return new Response(null, { status: 400 });
  }
  const addresses = Array.from({ length: scenario.personal }, (_, index) => ({
    context: "CitizenEntity",
    eDeliveryAddress: index === 0 ? sample.mailbox : "other-mailbox",
    organizationEpuapId: "sample-org",
  }));
  if (scenario.company) {
    addresses.push({
      context: "EntrepreneurEntity",
      eDeliveryAddress: sample.company,
      organizationEpuapId: "company-org",
    });
  }
  return Response.json({ eDeliveryAddressData: addresses });
};

const logout = (url: URL, scenario: AuthScenario): Response => {
  scenario.logoutCalls += 1;
  if (
    scenario.logoutRefused ||
    url.searchParams.get("id_token_hint") !== sample.identity
  ) {
    return maintenance();
  }
  const next = new URL(
    url.searchParams.get("post_logout_redirect_uri") ?? origins.dashboard
  );
  next.searchParams.set("state", url.searchParams.get("state") ?? "");
  return Response.redirect(next, 302);
};

export const fakeAuth = (scenario: AuthScenario) => {
  const codes = new Map<string, Code>();
  const authorize = (query: URLSearchParams, viaBroker: boolean): Response => {
    const target = new URL(query.get("redirect_uri") ?? origins.dashboard);
    const client = query.get("client_id") ?? "";
    const key = crypto.randomUUID();
    codes.set(key, {
      challenge: query.get("code_challenge") ?? "",
      client,
      target: target.href,
    });
    target.searchParams.set("code", key);
    target.searchParams.set("state", query.get("state") ?? "");
    if (viaBroker) {
      const relay = new URL(`${broker}/endpoint`, origins.app);
      relay.searchParams.set("return", target.href);
      return Response.redirect(relay, 303);
    }
    return Response.redirect(target, 302);
  };

  const authorization = (request: Request, url: URL): Response => {
    if (scenario.cookieRefused) {
      return Response.redirect(governmentSignIn, 302);
    }
    if (scenario.cookieFault === true) {
      return maintenance();
    }
    const query = url.searchParams;
    if (
      query.get("client_id") === clients.app &&
      query.get("via") !== "broker"
    ) {
      const next = new URL(`${broker}/login`, origins.app);
      next.search = query.toString();
      return Response.redirect(next, 303);
    }
    const cookie = request.headers.get("cookie") ?? "";
    if (
      !cookie.includes(`KEYCLOAK_IDENTITY=${sample.cookie}`) ||
      cookie.includes("nameless")
    ) {
      return Response.redirect(governmentSignIn, 302);
    }
    return authorize(query, query.get("via") === "broker");
  };

  const exchange = async (request: Request): Promise<Response> => {
    const params = new URLSearchParams(await request.text());
    const client = params.get("client_id");
    const grant = params.get("grant_type");
    const expires = grant === "refresh_token" ? 300 : scenario.accessSeconds;
    if (grant === "refresh_token") {
      const refusal = await refreshResult(request, scenario, client, params);
      if (refusal) {
        return refusal;
      }
    } else {
      const code = params.get("code") ?? "";
      const item = codes.get(code);
      codes.delete(code);
      if (
        grant !== "authorization_code" ||
        item?.client !== client ||
        item?.target !== params.get("redirect_uri") ||
        item?.challenge !== challenge(params.get("code_verifier") ?? "")
      ) {
        return new Response(null, { status: 400 });
      }
    }
    const claims = {
      auth_time: Math.floor(Date.now() / 1000),
      person_identifier: sample.person,
    };
    return Response.json({
      access_token:
        client === clients.dashboard
          ? `sample.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sample`
          : sample.access,
      expires_in: expires,
      id_token: sample.identity,
      refresh_expires_in: 1800,
      refresh_token: sample.refresh,
    });
  };

  return async (request: Request, url: URL): Promise<Response | undefined> => {
    if (url.pathname === authPath) {
      return authorization(request, url);
    }
    if (url.pathname === `${broker}/login`) {
      const next = new URL(authPath, origins.dashboard);
      next.search = url.search;
      next.searchParams.set("via", "broker");
      return Response.redirect(next, 303);
    }
    if (url.pathname === `${broker}/endpoint`) {
      return Response.redirect(
        url.searchParams.get("return") ?? origins.dashboard,
        302
      );
    }
    if (url.pathname === `${oidcPath}/token`) {
      return await exchange(request);
    }
    if (url.pathname === discoveryPath) {
      return await discover(request, scenario);
    }
    if (url.pathname === `${oidcPath}/logout`) {
      return logout(url, scenario);
    }
    return undefined;
  };
};
