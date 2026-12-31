import { cookieEnd, portalCookie } from "./cookies.ts";
import type { Cookie } from "./cookies.ts";
import { CliError, qrCommand } from "./errors.ts";
import { finishSignIn, startSignIn } from "./identity.ts";
import { resumeGovernment, startGovernment, startMobile } from "./qr-chain.ts";
import type { Choice } from "./qr-choice.ts";
import type { QrClock } from "./qr-clock.ts";
import {
  artifactRequest,
  codeLifetime,
  replaceEarly,
  requestCode,
  waitForCode,
} from "./qr-code.ts";
import { QrPicture } from "./qr-picture.ts";
import { qrError, qrInvalid } from "./qr-routes.ts";
import type { QrRequest } from "./qr-routes.ts";
import type { QrTransport } from "./qr-transport.ts";
import { completeSignIn } from "./session-sign-in.ts";
import type { Sessions } from "./session.ts";
import type { Portal } from "./transport.ts";

export interface QrOptions {
  qr?: string;
  wait: string;
  choose?: string;
}

export type QrEvent =
  | {
      event: "code_ready" | "code_replaced";
      path: string;
      deepLink: string;
      expiresAt: string;
      codeNumber: number;
    }
  | { event: "choice_needed"; options: Choice[] }
  | { event: "confirmed" }
  | { event: "signed_in"; data: ReturnType<Sessions["status"]> }
  | { event: "failed"; code: string; message: string; next: string };

type Emit = (event: QrEvent) => Promise<void>;

interface Waiting {
  picture: QrPicture;
  clock: QrClock;
  signal: AbortSignal;
  emit: Emit;
}

// oxlint-disable no-await-in-loop -- Publish and wait for exactly one valid code at a time.
const scanCode = async (qr: QrTransport, wait: Waiting): Promise<QrRequest> => {
  for (let codeNumber = 1; ; codeNumber += 1) {
    const { clock, picture, signal, emit } = wait;
    signal.throwIfAborted();
    const expiresAt = clock.now() + codeLifetime;
    const { bytes, deepLink, topic } = await requestCode(qr, signal);
    signal.throwIfAborted();
    picture.write(bytes);
    await emit({
      codeNumber,
      deepLink,
      event: codeNumber === 1 ? "code_ready" : "code_replaced",
      expiresAt: new Date(expiresAt).toISOString(),
      path: picture.path,
    });
    const scan = await waitForCode(
      qr,
      topic,
      expiresAt - replaceEarly,
      clock,
      signal
    );
    if (scan) {
      const request = artifactRequest(scan);
      await emit({ event: "confirmed" });
      return request;
    }
  }
};
// oxlint-enable no-await-in-loop

const prepareSession = async (
  portal: Portal,
  wait: Waiting,
  choose?: string
) => {
  const { signal, emit } = wait;
  const cookies: Cookie[] = [];
  const qr = portal.qr(cookies);
  const exchange = startSignIn("dashboard", undefined, true);
  await startGovernment(qr, exchange.url, signal);
  await startMobile(qr, signal);
  const request = await scanCode(qr, wait);
  const callback = await resumeGovernment(
    qr,
    request,
    exchange.target,
    {
      ask: async (options) => {
        await emit({ event: "choice_needed", options });
      },
      id: choose,
    },
    signal
  );
  const dashboard = await finishSignIn(
    portal,
    "dashboard",
    callback,
    exchange,
    signal
  );
  if (dashboard.kind !== "ok") {
    throw qrInvalid();
  }
  const saved = cookies.filter(portalCookie);
  return await completeSignIn(
    portal,
    dashboard.tokens,
    saved,
    Date.now(),
    cookieEnd(saved),
    signal
  );
};

const waitMs = (options: QrOptions): number => {
  const minutes = Number(options.wait);
  if (
    options.qr === undefined ||
    options.qr.length === 0 ||
    !/^\d+(?:\.\d+)?$/u.test(options.wait) ||
    !Number.isFinite(minutes) ||
    minutes <= 0 ||
    minutes > 60 ||
    (options.choose !== undefined && !/^[a-f0-9]{24}$/u.test(options.choose))
  ) {
    throw qrError(
      "USAGE",
      "Supply a picture path, a wait above zero and at most 60 minutes, and an emitted choice id when needed.",
      `${qrCommand} --wait <minutes>`
    );
  }
  return Math.max(1, Math.round(minutes * 60_000));
};

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Only emit trusted diagnostics from this command.
const qrFailure = (error: unknown): QrEvent => {
  const failure = error instanceof CliError ? error : qrInvalid();
  return {
    code: failure.code,
    event: "failed",
    message: failure.message,
    next: failure.code === "PORTAL_UNAVAILABLE" ? qrCommand : failure.recovery,
  };
};

export const qrLogin = async (
  options: QrOptions,
  online: () => { portal: Portal; sessions: Sessions },
  clock: QrClock,
  emit: Emit
): Promise<boolean> => {
  const stop = new AbortController();
  const interrupt = () => {
    stop.abort();
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  let deadline: AbortSignal | undefined;
  let event: QrEvent;
  try {
    deadline = clock.deadline(clock.now() + waitMs(options));
    const signal = AbortSignal.any([deadline, stop.signal]);
    const picture = new QrPicture(options.qr ?? "");
    const { portal, sessions } = online();
    const { generation } = sessions.saved();
    const replacement = await (async () => {
      try {
        return await prepareSession(
          portal,
          { clock, emit, picture, signal },
          options.choose
        );
      } finally {
        picture.remove();
      }
    })();
    signal.throwIfAborted();
    const data = await sessions.installSignIn(replacement, generation, signal);
    event = { data, event: "signed_in" };
  } catch (error) {
    let failure = error;
    if (stop.signal.aborted) {
      failure = qrError("SIGN_IN_STOPPED", "The QR sign-in was interrupted.");
    } else if (deadline?.aborted === true) {
      failure = qrError("SIGN_IN_TIMEOUT", "The wait for QR sign-in expired.");
    }
    event = qrFailure(failure);
  }
  try {
    await emit(event);
    return event.event === "signed_in";
  } finally {
    process.off("SIGTERM", interrupt);
    process.off("SIGINT", interrupt);
  }
};
