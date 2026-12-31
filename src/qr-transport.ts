import { randomBytes, randomInt } from "node:crypto";

import { cookieHeader, updateCookies } from "./cookies.ts";
import type { Cookie } from "./cookies.ts";
import { signInOrigins } from "./protocol.ts";
import type { Origin } from "./protocol.ts";
import type { QrClock } from "./qr-clock.ts";
import { ignoredQrStatuses, qrError } from "./qr-diagnostics.ts";
import type { QrStep } from "./qr-diagnostics.ts";
import { qrPaths, qrRequestName, qrRoute } from "./qr-routes.ts";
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
  readonly ignoredStatuses = ignoredQrStatuses();
  readonly #send: QrSend;
  readonly #mobileBase: string;
  readonly #proxy?: URL;
  readonly #cookies: Cookie[];
  readonly #clock: QrClock;
  readonly #debug?: (message: string) => void;

  constructor(
    send: QrSend,
    mobileBase: string,
    cookies: Cookie[],
    clock: QrClock,
    proxy?: URL,
    debug?: (message: string) => void
  ) {
    if (proxy && !Bun.semver.satisfies(Bun.version, ">=1.4.4")) {
      throw qrError(
        "QR_PROXY_UNSUPPORTED",
        "Upgrade to Bun 1.4.4 or newer for proxied QR sign-in.",
        "The Bun version cannot route the status WebSocket through the configured proxy.",
        "channel"
      );
    }
    this.#send = send;
    this.#mobileBase = mobileBase;
    this.#cookies = cookies;
    this.#proxy = proxy;
    this.#clock = clock;
    this.#debug = debug;
  }

  refuse(
    step: QrStep,
    check: string,
    request?: QrRequest,
    status?: number
  ): never {
    const target = request ? qrRequestName(request, status) : "invalid target";
    this.#debug?.(`${target} refused (${check})`);
    throw qrError(
      "REQUEST_NOT_ALLOWED",
      "The QR sign-in route refused a request.",
      `${check}: ${target}`,
      step
    );
  }

  async send(
    request: QrRequest,
    step: QrStep,
    signal: AbortSignal
  ): Promise<Response> {
    signal.throwIfAborted();
    const { url, referer, fields } = request;
    const route =
      qrRoute(request, step) ??
      this.refuse(
        step,
        "Target, method or fields outside the allowlist",
        request
      );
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
    const seconds = step === "confirmation" || step === "return" ? 30 : 10;
    const limit = this.#clock.deadline(this.#clock.now() + seconds * 1000);
    const requestSignal = AbortSignal.any([signal, limit]);
    try {
      const response = await this.#send(
        url,
        route.host,
        route.path,
        {
          body: fields,
          headers,
          method: fields ? "POST" : "GET",
        },
        requestSignal
      );
      updateCookies(this.#cookies, url, response.headers.getSetCookie(), true);
      return response;
    } catch {
      const check = limit.aborted
        ? `Exceeded the ${seconds}-second request deadline`
        : "HTTP request ended without a response";
      throw qrError(
        "PORTAL_UNAVAILABLE",
        "The sign-in request could not be completed.",
        `${check}: ${qrRequestName(request)}`,
        step
      );
    }
  }

  reportIgnoredStatuses(): string {
    const summary = this.ignoredStatuses.summary();
    this.#debug?.(summary);
    return summary;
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
}
