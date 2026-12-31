import { cookieEnd, portalCookie } from "./cookies.ts";
import type { Cookie } from "./cookies.ts";
import { CliError, qrCommand } from "./errors.ts";
import { callbackProblem, finishSignIn, startSignIn } from "./identity.ts";
import { startGovernment, startMobile } from "./qr-chain.ts";
import type { Choice } from "./qr-choice.ts";
import { returnBudget } from "./qr-clock.ts";
import type { QrClock } from "./qr-clock.ts";
import { artifactRequest } from "./qr-code.ts";
import { QrError, qrError, qrInvalid } from "./qr-diagnostics.ts";
import type { QrStep } from "./qr-diagnostics.ts";
import { readChoiceLine } from "./qr-input.ts";
import type { QrInput } from "./qr-input.ts";
import { QrPicture } from "./qr-picture.ts";
import { resumeGovernment } from "./qr-return.ts";
import type { Scan } from "./qr-stomp.ts";
import { waitForScan } from "./qr-wait.ts";
import type { CodeEvent } from "./qr-wait.ts";
import { completeSignIn } from "./session-sign-in.ts";
import type { Sessions } from "./session.ts";
import type { Portal } from "./transport.ts";

export interface QrOptions {
  qr?: string;
  wait: string;
  choose?: string;
}

export type QrEvent =
  | CodeEvent
  | { event: "choice_needed"; options: Choice[] }
  | { event: "confirmed" }
  | { event: "signed_in"; data: ReturnType<Sessions["status"]> }
  | {
      event: "failed";
      code: string;
      message: string;
      next: string;
      step: QrStep;
      reason: string;
    };

type Emit = (event: QrEvent) => Promise<void>;

interface Flow {
  clock: QrClock;
  emit: Emit;
  input: QrInput;
  stop: AbortSignal;
  step: QrStep;
  context?: string;
  ignoredStatuses?: string;
  scanDeadline?: AbortSignal;
  budget?: ReturnType<typeof returnBudget>;
}

const waitMs = (options: QrOptions): number => {
  const minutes = Number(options.wait);
  if (options.qr === undefined || options.qr === "") {
    throw qrError(
      "USAGE",
      "Supply the new picture path with --qr.",
      "Missing --qr path.",
      "options"
    );
  }
  if (
    !/^\d+(?:\.\d+)?$/u.test(options.wait) ||
    !Number.isFinite(minutes) ||
    minutes <= 0 ||
    minutes > 25
  ) {
    throw qrError(
      "USAGE",
      "Supply a wait above zero and at most 25 minutes.",
      "Invalid --wait range.",
      "options"
    );
  }
  if (
    options.choose !== undefined &&
    options.choose !== "-" &&
    !/^[a-f0-9]{24}$/u.test(options.choose)
  ) {
    throw qrError(
      "USAGE",
      "Supply an offered choice id or use --choose - to answer on stdin.",
      "Invalid --choose format.",
      "options"
    );
  }
  return Math.max(1, Math.round(minutes * 60_000));
};

const prepareSession = async (
  portal: Portal,
  picture: QrPicture,
  flow: Flow,
  choose?: string
) => {
  const { clock, emit, input, stop, scanDeadline } = flow;
  const signal = AbortSignal.any(scanDeadline ? [stop, scanDeadline] : [stop]);
  const cookies: Cookie[] = [];
  const qr = portal.qr(cookies, clock);
  const exchange = startSignIn("dashboard", undefined, true);
  flow.step = "entry";
  await startGovernment(qr, exchange.url, signal);
  flow.step = "provider";
  await startMobile(qr, signal);
  flow.step = "channel";
  let scan: Scan;
  try {
    scan = await waitForScan(qr, { clock, emit, picture, signal });
  } finally {
    flow.ignoredStatuses = qr.reportIgnoredStatuses();
  }
  flow.step = "confirmation";
  const budget = returnBudget(clock, stop);
  flow.budget = budget;
  await emit({ event: "confirmed" });

  const artifact = artifactRequest(qr, scan);
  flow.step = "return";
  const callback = await resumeGovernment(
    qr,
    artifact,
    exchange.target,
    {
      ask: async (options) => {
        flow.step = "choice";
        await emit({ event: "choice_needed", options });
        if (choose !== "-") {
          return null;
        }
        const ids = new Set(options.map(({ id }) => id));
        const answer = await budget.readChoice(
          async (choiceSignal) => await readChoiceLine(input, ids, choiceSignal)
        );
        flow.step = "return";
        return answer;
      },
      id: choose,
    },
    budget.signal
  );
  flow.step = "session";
  const problem = callbackProblem(callback, exchange);
  if (problem !== undefined) {
    throw qrInvalid(`${problem} GET edoreczenia.gov.pl /`, "session");
  }
  const completion = portal.forQrCompletion(clock, (note) => {
    flow.context = note;
  });
  const dashboard = await finishSignIn(
    completion,
    "dashboard",
    callback,
    exchange,
    budget.signal()
  );
  if (dashboard.kind !== "ok") {
    throw qrInvalid(
      "The dashboard token exchange did not return usable tokens.",
      "session"
    );
  }
  const saved = cookies.filter(portalCookie);
  return await completeSignIn(
    completion,
    dashboard.tokens,
    saved,
    Date.now(),
    cookieEnd(saved),
    budget.signal()
  );
};

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Only emit trusted diagnostics from this command.
const qrFailure = (error: unknown, flow: Flow): QrEvent => {
  let failure =
    error instanceof CliError
      ? error
      : qrInvalid(
          "The operation ended before a supported response was available."
        );
  if (flow.stop.aborted) {
    failure = qrError("SIGN_IN_STOPPED", "The QR sign-in was interrupted.");
  } else if (flow.budget?.expired() === true) {
    failure = qrError(
      "SIGN_IN_TIMEOUT",
      "The post-scan sign-in budget expired.",
      "Two-minute completion budget expired."
    );
  } else if (!flow.budget && flow.scanDeadline?.aborted === true) {
    failure = qrError(
      "SIGN_IN_TIMEOUT",
      "The wait for QR sign-in expired.",
      "The scan deadline expired."
    );
  }
  const detail = failure instanceof QrError ? failure.reason : failure.message;
  const timedOut =
    failure.code === "SIGN_IN_TIMEOUT" || failure.code === "CHOICE_TIMEOUT";
  return {
    code: failure.code,
    event: "failed",
    message: failure.message,
    next:
      failure.code === "CHOICE_NEEDED"
        ? `${qrCommand} --choose <id>`
        : qrCommand,
    reason: [detail, flow.context, timedOut ? flow.ignoredStatuses : undefined]
      .filter(Boolean)
      .join(" "),
    step: (failure instanceof QrError ? failure.step : undefined) ?? flow.step,
  };
};

export const qrLogin = async (
  options: QrOptions,
  online: () => { portal: Portal; sessions: Sessions },
  clock: QrClock,
  emit: Emit,
  input: QrInput
): Promise<boolean> => {
  const stop = new AbortController();
  const interrupt = () => {
    stop.abort();
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  const flow: Flow = { clock, emit, input, step: "options", stop: stop.signal };
  try {
    let event: QrEvent;
    try {
      flow.scanDeadline = clock.deadline(clock.now() + waitMs(options));
      const picture = new QrPicture(options.qr ?? "");
      const { portal, sessions } = online();
      const { generation } = sessions.saved();
      const replacement = await (async () => {
        try {
          return await prepareSession(portal, picture, flow, options.choose);
        } finally {
          picture.remove();
        }
      })();
      const signal = flow.budget?.signal() ?? stop.signal;
      signal.throwIfAborted();
      const data = await sessions.installSignIn(
        replacement,
        generation,
        signal
      );
      event = { data, event: "signed_in" };
    } catch (error) {
      event = qrFailure(error, flow);
    }
    await emit(event);
    return event.event === "signed_in";
  } finally {
    process.off("SIGTERM", interrupt);
    process.off("SIGINT", interrupt);
  }
};
