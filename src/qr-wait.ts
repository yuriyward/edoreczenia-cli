import type { QrClock } from "./qr-clock.ts";
import {
  codeGrace,
  codeLifetime,
  replaceEarly,
  requestCode,
  watchCode,
} from "./qr-code.ts";
import { qrError } from "./qr-diagnostics.ts";
import type { QrPicture } from "./qr-picture.ts";
import type { Scan } from "./qr-stomp.ts";
import type { QrTransport } from "./qr-transport.ts";

export interface CodeEvent {
  event: "code_ready" | "code_replaced";
  path: string;
  deepLink: string;
  expiresAt: string;
  codeNumber: number;
}

const untilAbort = async (signal: AbortSignal): Promise<void> => {
  if (!signal.aborted) {
    const stopped = Promise.withResolvers<undefined>();
    signal.addEventListener(
      "abort",
      () => {
        stopped.resolve();
      },
      { once: true }
    );
    await stopped.promise;
  }
};

interface Waiting {
  picture: QrPicture;
  clock: QrClock;
  signal: AbortSignal;
  emit: (event: CodeEvent) => Promise<void>;
}

interface ScanState {
  newestCode: number;
  scan?: Scan;
}

const monitor = async (
  connection: Promise<Scan | null>,
  active: AbortSignal,
  state: ScanState,
  complete: AbortController,
  codeNumber: number
): Promise<void> => {
  try {
    const scan = await connection;
    if (scan && !active.aborted) {
      state.scan = scan;
      complete.abort();
    }
  } catch (error) {
    if (!active.aborted && codeNumber === state.newestCode) {
      complete.abort(error);
    }
  }
};

// oxlint-disable no-await-in-loop -- Publish sequentially while prior codes still have active channels.
export const waitForScan = async (
  qr: QrTransport,
  wait: Waiting
): Promise<Scan> => {
  const { clock, picture, emit } = wait;
  const complete = new AbortController();
  const signal = AbortSignal.any([wait.signal, complete.signal]);
  const channels: Promise<void>[] = [];
  const state: ScanState = { newestCode: 0 };
  try {
    for (let codeNumber = 1; ; codeNumber += 1) {
      signal.throwIfAborted();
      const expiresAt = clock.now() + codeLifetime;
      const { bytes, deepLink, topic } = await requestCode(qr, signal);
      signal.throwIfAborted();
      const active = AbortSignal.any([
        signal,
        clock.deadline(expiresAt + codeGrace),
      ]);
      state.newestCode = codeNumber;
      const ready = Promise.withResolvers<undefined>();
      const connection = watchCode(qr, topic, clock, active, ready.resolve);
      channels.push(monitor(connection, active, state, complete, codeNumber));
      await Promise.race([ready.promise, untilAbort(active)]);
      signal.throwIfAborted();
      if (active.aborted) {
        throw qrError(
          "STATUS_CHANNEL_UNAVAILABLE",
          "The code expired before the status channel subscribed.",
          "The status subscription did not become ready before the code expired.",
          "channel"
        );
      }
      picture.write(bytes);
      await emit({
        codeNumber,
        deepLink,
        event: codeNumber === 1 ? "code_ready" : "code_replaced",
        expiresAt: new Date(expiresAt).toISOString(),
        path: picture.path,
      });
      // Rotation only publishes a replacement. The prior subscription has its own end.
      await untilAbort(
        AbortSignal.any([signal, clock.deadline(expiresAt - replaceEarly)])
      );
    }
  } catch (error) {
    if (state.scan) {
      return state.scan;
    }
    signal.throwIfAborted();
    throw error;
  } finally {
    complete.abort();
    await Promise.all(channels);
  }
};
// oxlint-enable no-await-in-loop
