import { json, record, signInOrigins, string } from "./protocol.ts";
import type { QrClock } from "./qr-clock.ts";
import { pngBytes } from "./qr-picture.ts";
import { qrDenied, qrInvalid, qrPaths } from "./qr-routes.ts";
import type { QrRequest } from "./qr-routes.ts";
import { readScan } from "./qr-stomp.ts";
import type { Scan } from "./qr-stomp.ts";
import type { QrTransport } from "./qr-transport.ts";

export const codeLifetime = 5 * 60_000;
export const replaceEarly = 10_000;
const retryDelay = 1000;
const mobile = new URL("/", signInOrigins.mobile);

export const requestCode = async (qr: QrTransport, signal: AbortSignal) => {
  const url = new URL(qrPaths.picture, mobile);
  const response = await qr.send({ referer: mobile, url }, signal);
  const raw = record(await json(response));
  const token = string(raw.token);
  const picture = string(raw.value);
  const parts = token?.split(";");
  const topic = parts?.[7];
  if (
    response.status !== 200 ||
    token === undefined ||
    picture === undefined ||
    parts?.length !== 15 ||
    topic === undefined ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(topic)
  ) {
    throw qrInvalid();
  }
  return {
    bytes: pngBytes(picture),
    deepLink: `mobywatel://app/institutions?qrCode=${parts.map(encodeURIComponent).join(";")}`,
    topic,
  };
};

export const artifactRequest = ({ action, artifact }: Scan): QrRequest => {
  const url = URL.parse(action);
  if (
    !url ||
    url.origin !== signInOrigins.government ||
    url.pathname !== qrPaths.samlArtifact ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    return qrDenied();
  }
  return {
    fields: new URLSearchParams({ SAMLart: artifact }),
    referer: mobile,
    url,
  };
};

const socketInfo = async (
  qr: QrTransport,
  clock: QrClock,
  signal: AbortSignal
): Promise<void> => {
  const url = new URL(qrPaths.info, mobile);
  url.searchParams.set("t", String(clock.now()));
  const response = await qr.send({ referer: mobile, url }, signal);
  const info = record(await json(response));
  if (response.status !== 200 || info.websocket !== true) {
    throw qrInvalid();
  }
};

// oxlint-disable no-await-in-loop -- Reconnect the status channel for the current code.
export const waitForCode = async (
  qr: QrTransport,
  topic: string,
  replaceAt: number,
  clock: QrClock,
  signal: AbortSignal
): Promise<Scan | undefined> => {
  const codeSignal = AbortSignal.any([signal, clock.deadline(replaceAt)]);
  let upgradeFailures = 0;
  try {
    while (!codeSignal.aborted) {
      await socketInfo(qr, clock, codeSignal);
      codeSignal.throwIfAborted();
      const { scan, upgraded } = await readScan(
        qr.connect(),
        topic,
        codeSignal
      );
      if (scan && !codeSignal.aborted) {
        return scan;
      }
      upgradeFailures = upgraded ? 0 : upgradeFailures + 1;
      if (!codeSignal.aborted && upgradeFailures > 1) {
        qr.upgradeFailed();
      }
      await clock.sleep(retryDelay, codeSignal);
    }
  } catch (error) {
    if (!codeSignal.aborted) {
      throw error;
    }
  }
  signal.throwIfAborted();
  return undefined;
};
// oxlint-enable no-await-in-loop
