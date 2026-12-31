import { CliError, qrCommand } from "./errors.ts";

export type QrStep =
  | "options"
  | "entry"
  | "entries"
  | "provider"
  | "picture"
  | "link"
  | "channel"
  | "confirmation"
  | "return"
  | "choice"
  | "session";

export class QrError extends CliError {
  readonly reason: string;
  readonly step?: QrStep;

  constructor(code: string, message: string, reason: string, step?: QrStep) {
    super(code, message, qrCommand);
    this.name = "QrError";
    this.reason = reason;
    this.step = step;
  }
}

export const qrError = (
  code: string,
  message: string,
  reason = message,
  step?: QrStep
): QrError => new QrError(code, message, reason, step);

export const qrInvalid = (reason: string, step?: QrStep): QrError =>
  qrError(
    "SIGN_IN_RESPONSE",
    "The portal returned an unsupported sign-in response.",
    reason,
    step
  );

export const fieldNames = (names: Iterable<string>): string =>
  [...new Set(names)]
    .slice(0, 20)
    .map((name) =>
      /^[\p{L}\p{N}_.:[\]-]{1,60}$/u.test(name)
        ? name.replaceAll(/\p{Nd}{6,}/gu, "<id>")
        : "<field>"
    )
    .join(", ");
