import type { Listed } from "./letter-shapes.ts";

export const command = "bun run src/cli.ts";
export const importCommand = `${command} auth import --cookies -`;
export const qrCommand = `${command} auth login --qr <file.png>`;
export const statusCommand = `${command} auth status`;
export const getCommand = `${command} letters get <id> --live`;
export const listCommand = `${command} letters list --live`;
export const openCommand = `${command} letters open <id> --user-confirmed`;
export const syncCommand = `${command} sync`;
export const downloadCommand = `${command} letters download <id> --to <new-folder>`;

interface ErrorDetails {
  letter?: Listed["listControls"];
  mailboxes?: { entry: number; context: string }[];
}

export class CliError extends Error {
  readonly code: string;
  readonly recovery: string;
  readonly exitCode: number;
  readonly details?: ErrorDetails;

  constructor(
    code: string,
    message: string,
    recovery: string,
    exitCode = 1,
    details?: ErrorDetails
  ) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.recovery = recovery;
    this.exitCode = exitCode;
    this.details = details;
  }
}

export const openingNotSent = (): CliError =>
  new CliError(
    "OPENING_NOT_SENT",
    "The opening request did not reach the portal.",
    openCommand
  );

export const usage = (
  message: string,
  recovery = `${command} --help`
): CliError => new CliError("USAGE", message, recovery, 2);

export const unavailable = (recovery: string, connection = false): CliError =>
  new CliError(
    "PORTAL_UNAVAILABLE",
    connection
      ? "Could not connect to the portal. The portal may be refusing connections from foreign addresses."
      : "The portal did not return a usable response. If the connection failed, the portal may be refusing connections from foreign addresses.",
    recovery
  );

export const denied = (): never => {
  throw new CliError(
    "REQUEST_NOT_ALLOWED",
    "The transport refused the request before contacting the portal.",
    listCommand
  );
};
