import { randomBytes, randomInt } from "node:crypto";

import { cookieHeader, updateCookies } from "./cookies.ts";
import type { Cookie } from "./cookies.ts";
import { importCommand } from "./errors.ts";
import { signInOrigins } from "./protocol.ts";
import type { Origin } from "./protocol.ts";
import { qrError, qrPaths, qrRoute } from "./qr-routes.ts";
import type { QrRequest } from "./qr-routes.ts";

export type QrSend = (
  url: URL,
  host: Origin,
  path: string,
  init: RequestInit,
  signal: AbortSignal
) => Promise<Response>;

const accept = (url: URL): string => {
  switch (url.pathname) {
    case qrPaths.entries: {
      return "application/v2+json";
    }
    case qrPaths.picture:
    case qrPaths.info: {
      return "application/json";
    }
    default: {
      return "text/html,*/*";
    }
  }
};

const webSocket = (target: URL, options: Bun.WebSocketOptions): WebSocket =>
  // @ts-expect-error The DOM constructor overload shadows Bun's options here.
  new WebSocket(target, options);

const proxyUpgrade = (
  target: URL,
  options: Bun.WebSocketOptions
): WebSocket => {
  const { NO_PROXY: upper, no_proxy: lower } = process.env;
  // Bun checks these synchronously and ignores the fetch-specific respectNoProxy flag.
  delete process.env.NO_PROXY;
  delete process.env.no_proxy;
  try {
    return webSocket(target, options);
  } finally {
    if (upper !== undefined) {
      process.env.NO_PROXY = upper;
    }
    if (lower !== undefined) {
      process.env.no_proxy = lower;
    }
  }
};

export class QrTransport {
  readonly #send: QrSend;
  readonly #mobileBase: string;
  readonly #proxy?: URL;
  readonly #cookies: Cookie[];
  readonly #debug?: (message: string) => void;

  constructor(
    send: QrSend,
    mobileBase: string,
    cookies: Cookie[],
    proxy?: URL,
    debug?: (message: string) => void
  ) {
    if (proxy && !Bun.semver.satisfies(Bun.version, ">=1.4.4")) {
      throw qrError(
        "QR_PROXY_UNSUPPORTED",
        "This Bun version cannot route the QR status WebSocket through the configured proxy. Upgrade to Bun 1.4.4 or later and rerun QR sign-in, or import browser cookies.",
        importCommand
      );
    }
    this.#send = send;
    this.#mobileBase = mobileBase;
    this.#cookies = cookies;
    this.#proxy = proxy;
    this.#debug = debug;
  }

  async send(request: QrRequest, signal: AbortSignal): Promise<Response> {
    const { url, referer, fields } = request;
    const { host, path } = qrRoute(request);
    const headers = new Headers({ Accept: accept(url) });
    const cookie = cookieHeader(this.#cookies, url);
    if (cookie) {
      headers.set("Cookie", cookie);
    }
    if (referer) {
      headers.set("Referer", referer.origin + referer.pathname);
      if (fields) {
        headers.set("Origin", referer.origin);
      }
    }
    const response = await this.#send(
      url,
      host,
      path,
      {
        body: fields,
        headers,
        method: fields ? "POST" : "GET",
      },
      AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    );
    updateCookies(this.#cookies, url, response.headers.getSetCookie(), true);
    return response;
  }

  connect(): WebSocket {
    const server = String(randomInt(1000)).padStart(3, "0");
    const id = randomBytes(6).toString("base64url");
    const url = new URL(
      `/statuswebsocket/${server}/${id}/websocket`,
      signInOrigins.mobile
    );
    const cookie = cookieHeader(this.#cookies, url);
    const target = new URL(url.pathname, this.#mobileBase);
    target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
    // @ts-expect-error Bun 1.4.4 accepts false to force a direct upgrade.
    const proxy: Bun.WebSocketOptions["proxy"] = this.#proxy ?? false;
    const options: Bun.WebSocketOptions = {
      headers: { Origin: url.origin, ...(cookie && { Cookie: cookie }) },
      proxy,
    };
    const socket = this.#proxy
      ? proxyUpgrade(target, options)
      : webSocket(target, options);
    socket.addEventListener(
      "open",
      () => {
        this.#debug?.(
          "GET login.mobywatel.gov.pl /statuswebsocket/<server>/<session>/websocket 101"
        );
      },
      { once: true }
    );
    return socket;
  }

  upgradeFailed(): void {
    if (this.#proxy) {
      throw qrError(
        "QR_PROXY_UNAVAILABLE",
        "Could not open the QR status WebSocket through the configured proxy. Check that the proxy permits WebSocket tunnels."
      );
    }
  }
}
