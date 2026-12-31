import { json, record, signInOrigins, string } from "./protocol.ts";
import type { QrClock } from "./qr-clock.ts";
import { QrError, qrError, qrInvalid } from "./qr-diagnostics.ts";
import { pngBytes } from "./qr-picture.ts";
import { qrPaths, qrRequestName, qrRoute } from "./qr-routes.ts";
import type { QrRequest } from "./qr-routes.ts";
import { readScan } from "./qr-stomp.ts";
import type { Scan } from "./qr-stomp.ts";
import type { QrTransport } from "./qr-transport.ts";

export const codeLifetime = 5 * 60_000;
export const replaceEarly = 10_000;
export const codeGrace = 30_000;
const retryDelay = 1000;
const mobile = new URL("/", signInOrigins.mobile);

export const requestCode = async (qr: QrTransport, signal: AbortSignal) => {
  const request = { referer: mobile, url: new URL(qrPaths.picture, mobile) };
  const response = await qr.send(request, "picture", signal);
  const raw = record(await json(response));
  const token = string(raw.token);
  const picture = string(raw.value);
  const parts = token?.split(";");
  const topic = parts?.[7];
  const where = qrRequestName(request, response.status);
  if (response.status !== 200 || picture === undefined) {
    throw qrInvalid(
      `Expected an HTTP 200 response with a picture: ${where}`,
      "picture"
    );
  }
  if (
    token === undefined ||
    parts?.length !== 15 ||
    topic === undefined ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(topic)
  ) {
    throw qrInvalid(
      `Expected a 15-field token with a topic UUID: ${where}`,
      "link"
    );
  }
  return {
    bytes: pngBytes(picture),
    deepLink: `mobywatel://app/institutions?qrCode=${token}`,
    topic,
  };
};

export const artifactRequest = (
  qr: QrTransport,
  { action, artifact }: Scan
): QrRequest => {
  const base = new URL(qrPaths.governmentLogin, signInOrigins.government);
  const url =
    URL.parse(action, base) ??
    qr.refuse("confirmation", "Malformed artifact action");
  const request = {
    fields: new URLSearchParams({ SAMLart: artifact }),
    referer: mobile,
    url,
  };
  if (!qrRoute(request, "confirmation")) {
    return qr.refuse(
      "confirmation",
      "Artifact action is outside the login.gov.pl HTTPS login path",
      request
    );
  }
  return request;
};

const socketInfo = async (
  qr: QrTransport,
  clock: QrClock,
  signal: AbortSignal
): Promise<void> => {
  const url = new URL(qrPaths.info, mobile);
  url.searchParams.set("t", String(clock.now()));
  const request = { referer: mobile, url };
  const response = await qr.send(request, "channel", signal);
  const info = record(await json(response));
  if (response.status !== 200 || info.websocket !== true) {
    throw qrInvalid(
      `Expected WebSocket support from SockJS info: ${qrRequestName(request, response.status)}`,
      "channel"
    );
  }
};

const channelPath =
  "login.mobywatel.gov.pl /statuswebsocket/<server>/<session>/websocket";

const attemptStatus = async (
  qr: QrTransport,
  topic: string,
  clock: QrClock,
  signal: AbortSignal,
  ready: () => void,
  needsInfo: boolean
) => {
  let subscribedAt: number | undefined;
  try {
    if (needsInfo) {
      await socketInfo(qr, clock, signal);
    }
    signal.throwIfAborted();
    const scan = await readScan(
      qr.connect(),
      topic,
      signal,
      () => {
        subscribedAt = clock.now();
        ready();
      },
      qr.ignoredStatuses
    );
    return {
      healthy:
        subscribedAt !== undefined && clock.now() - subscribedAt >= 10_000,
      reason: `The WebSocket closed or stopped responding at ${channelPath}`,
      scan,
    };
  } catch (error) {
    const reason =
      error instanceof QrError
        ? error.reason
        : `Could not open the WebSocket at ${channelPath}`;
    return { healthy: false, reason, scan: undefined };
  }
};

// oxlint-disable no-await-in-loop -- Reconnect on the same QR topic.
export const watchCode = async (
  qr: QrTransport,
  topic: string,
  clock: QrClock,
  signal: AbortSignal,
  ready: () => void
): Promise<Scan | null> => {
  let failures = 0;
  let initial = true;
  while (!signal.aborted) {
    const needsInfo = initial || failures !== 1;
    initial = false;
    const { healthy, reason, scan } = await attemptStatus(
      qr,
      topic,
      clock,
      signal,
      ready,
      needsInfo
    );
    if (signal.aborted || scan) {
      return scan ?? null;
    }
    failures = healthy ? 1 : failures + 1;
    if (failures === 5) {
      throw qrError(
        "STATUS_CHANNEL_UNAVAILABLE",
        "The QR status channel failed five times in a row.",
        `Five consecutive status channel failures. ${reason}`,
        "channel"
      );
    }
    if (failures > 1) {
      await clock.sleep(retryDelay, signal);
    }
  }
  return null;
};
// oxlint-enable no-await-in-loop
