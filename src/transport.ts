import { cookieHeader, updateCookies } from "./cookies.ts";
import type { Cookie } from "./cookies.ts";
import {
  denied,
  importCommand,
  listCommand,
  openingNotSent,
  qrCommand,
  unavailable,
} from "./errors.ts";
import { receiveFile } from "./file-idle.ts";
import type { Mailbox } from "./mailbox-gate.ts";
import { MailboxClient } from "./mailbox.ts";
import {
  discoveryPath,
  allOrigins,
  oidcPath,
  origins,
  portalOrigin,
  realmPath,
} from "./protocol.ts";
import type { BaseUrls, Client, Origin } from "./protocol.ts";
import type { QrClock } from "./qr-clock.ts";
import { QrTransport } from "./qr-transport.ts";

const userAgent =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

export const authTimeout = 30_000;
const authRequestTimeout = (signal: AbortSignal): AbortSignal =>
  AbortSignal.any([signal, AbortSignal.timeout(10_000)]);

type Debug = (message: string) => void;

interface TransportTiming {
  fileIdleMs?: number;
  authDeadline?: (signal: AbortSignal) => AbortSignal;
  authTrace?: Debug;
}

const cookieRoute = (url: URL): string => {
  const host = portalOrigin(url);
  const path = url.pathname;
  if ((host === "dashboard" || host === "app") && path === `${oidcPath}/auth`) {
    return path;
  }
  if (host === "dashboard" && path === `${realmPath}/broker/mlpz/login`) {
    return path;
  }
  if (host === "app" && path === `${realmPath}/broker/keycloak-oidc/endpoint`) {
    return path;
  }
  if (host === "app" && path === `${realmPath}/broker/keycloak-oidc/login`) {
    return path;
  }
  return denied();
};

type Access = string | (() => Promise<string>);

const requestToken = async (
  access: Access,
  opening: boolean
): Promise<string> => {
  try {
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Live commands provide a renewable token callback.
    return typeof access === "function" ? await access() : access;
  } catch (error) {
    if (opening) {
      throw openingNotSent();
    }
    throw error;
  }
};

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Fetch errors cross the runtime boundary here.
const refusedBeforeDispatch = (error: unknown, proxied: boolean): boolean =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ECONNREFUSED" ||
    error.code === "ENOTFOUND" ||
    error.code === "EAI_AGAIN" ||
    (proxied && error.code === "ERR_PROXY_TUNNEL"));

export class Portal {
  readonly #bases: BaseUrls;
  readonly #debug?: Debug;
  readonly #proxy?: URL;
  readonly #fileIdleMs: number;
  readonly #authDeadline: (signal: AbortSignal) => AbortSignal;
  readonly #authTrace?: Debug;

  constructor(
    bases: BaseUrls = origins,
    debug?: Debug,
    proxy?: URL,
    timing: TransportTiming = {}
  ) {
    this.#bases = { ...bases };
    this.#debug = debug;
    this.#proxy = proxy;
    this.#fileIdleMs = timing.fileIdleMs ?? 60_000;
    this.#authDeadline = timing.authDeadline ?? authRequestTimeout;
    this.#authTrace = timing.authTrace;
  }

  async #send(
    url: URL,
    path: string,
    init: RequestInit,
    signal: AbortSignal,
    recovery = listCommand,
    opening = false,
    host: Origin = portalOrigin(url) ?? denied()
  ): Promise<Response> {
    const mappedUrl = new URL(this.#bases[host] ?? allOrigins[host]);
    mappedUrl.pathname = url.pathname;
    mappedUrl.search = url.search;
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    headers.set("User-Agent", userAgent);
    let response: Response;
    try {
      // @types/bun 1.4.1 omits the verified Bun 1.4.4 direct and NO_PROXY controls.
      // @ts-expect-error Bun 1.4.4 supports false for direct requests.
      const proxy: BunFetchRequestInit["proxy"] = this.#proxy
        ? { respectNoProxy: false, url: this.#proxy }
        : false;
      response = await fetch(mappedUrl, {
        ...init,
        headers,
        // Bun re-sends a request if a reused connection drops. Opening must go out only once.
        keepalive: false,
        proxy,
        redirect: "manual",
        signal,
      });
    } catch (error) {
      const note = `${method} ${url.host} ${path} unavailable`;
      this.#debug?.(note);
      this.#authTrace?.(note);
      if (opening && refusedBeforeDispatch(error, this.#proxy !== undefined)) {
        throw openingNotSent();
      }
      throw unavailable(recovery, true);
    }
    const target = `${method} ${url.host} ${path}`;
    this.#debug?.(`${target} ${response.status}`);
    this.#authTrace?.(`${target} HTTP ${response.status}`);
    return response;
  }

  qr(cookies: Cookie[], clock: QrClock): QrTransport {
    return new QrTransport(
      async (url, host, path, init, signal) =>
        await this.#send(url, path, init, signal, qrCommand, false, host),
      this.#bases.mobile ?? allOrigins.mobile,
      cookies,
      clock,
      this.#proxy,
      this.#debug
    );
  }

  forQrCompletion(clock: QrClock, authTrace: Debug): Portal {
    return new Portal(this.#bases, this.#debug, this.#proxy, {
      authDeadline: (signal) =>
        AbortSignal.any([signal, clock.deadline(clock.now() + 30_000)]),
      authTrace,
    });
  }

  async cookieHop(
    url: URL,
    cookies: Cookie[],
    signal: AbortSignal
  ): Promise<Response> {
    const path = cookieRoute(url);
    return await this.#cookieRequest(url, path, cookies, signal);
  }

  async #cookieRequest(
    url: URL,
    path: string,
    cookies: Cookie[],
    signal: AbortSignal
  ): Promise<Response> {
    const cookie = cookieHeader(cookies, url);
    const response = await this.#send(
      url,
      path,
      {
        headers: { Accept: "text/html,*/*", ...(cookie && { Cookie: cookie }) },
        method: "GET",
      },
      this.#authDeadline(signal)
    );
    updateCookies(cookies, url, response.headers.getSetCookie());
    return response;
  }

  async token(
    client: Client,
    body: URLSearchParams,
    signal: AbortSignal
  ): Promise<Response> {
    const path = `${oidcPath}/token`;
    const url = new URL(path, origins[client]);
    return await this.#send(
      url,
      path,
      { body, headers: { Accept: "application/json" }, method: "POST" },
      this.#authDeadline(signal)
    );
  }

  async discover(
    access: string,
    personId: string,
    signal: AbortSignal
  ): Promise<Response> {
    const url = new URL(discoveryPath, origins.dashboard);
    return await this.#send(
      url,
      discoveryPath,
      {
        body: JSON.stringify({ idType: "PESEL", idValue: personId }),
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${access}`,
          "Content-Type": "application/json",
        },
        method: "POST",
      },
      this.#authDeadline(signal),
      importCommand
    );
  }

  async logout(
    idToken: string,
    redirect: URL,
    state: string,
    cookies: Cookie[],
    signal: AbortSignal
  ): Promise<Response> {
    const path = `${oidcPath}/logout`;
    const url = new URL(path, origins.app);
    url.search = new URLSearchParams({
      id_token_hint: idToken,
      post_logout_redirect_uri: redirect.href,
      state,
    }).toString();
    return await this.#cookieRequest(url, path, cookies, signal);
  }

  mailbox(
    mailbox: Mailbox,
    access: Access,
    recovery = listCommand
  ): MailboxClient {
    return new MailboxClient(
      mailbox,
      async (request, { accept, file, opening, path }) => {
        const token = await requestToken(access, opening === true);
        const headers = new Headers({
          Accept: accept,
          "Accept-Encoding": "identity",
          Authorization: `Bearer ${token}`,
        });
        if (request.body !== undefined) {
          headers.set("Content-Type", "application/json");
        }
        const receive = async (signal: AbortSignal) =>
          await this.#send(
            request.url,
            path,
            {
              body: request.body && JSON.stringify(request.body),
              headers,
              method: request.method,
            },
            signal,
            recovery,
            opening
          );
        return file === true
          ? await receiveFile(receive, this.#fileIdleMs)
          : await receive(
              AbortSignal.timeout(opening === true ? 60_000 : 5 * 60_000)
            );
      }
    );
  }
}
