import { cookieEnd, importCookies } from "./cookies.ts";
import {
  CliError,
  importCommand,
  listCommand,
  statusCommand,
  unavailable,
} from "./errors.ts";
import { cookieSignIn, logoutUnknown, serverLogout } from "./identity.ts";
import { refresh } from "./oauth-tokens.ts";
import {
  completeSignIn,
  cookiesRefused,
  requireSignIn,
} from "./session-sign-in.ts";
import type { SessionStore, Session } from "./session-store.ts";
import type { Portal } from "./transport.ts";
import { authTimeout } from "./transport.ts";

export const renewBefore = 60_000;

export const renewalDueAt = (session: Session): number => {
  const { accessEndsAt } = session.tokens;
  if (accessEndsAt >= session.endsAt) {
    return session.endsAt;
  }
  const last = session.lastRenewalAt ?? 0;
  // A freshly issued token can be shorter than the renewal window near expiry.
  return Math.max(
    accessEndsAt - renewBefore,
    Math.min(accessEndsAt, last + renewBefore)
  );
};

export type Renewal =
  | { kind: "ok"; session: Session }
  | { kind: "absent" | "expired" | "refused" | "logout" | "outage" };

const status = (session: Session | null, ended: string | null) => {
  if (!session) {
    return { alive: false, next: importCommand, state: ended ?? "signed_out" };
  }
  const now = Date.now();
  const expired = session.endsAt <= now;
  const fresh = session.tokens.accessEndsAt > now;
  const activeState = fresh ? "active" : "renewal_needed";
  const activeNext = fresh ? undefined : listCommand;
  const state = expired ? "expired" : activeState;
  return {
    alive: !expired && (fresh || null),
    companyMailbox: session.hasCompanyMailbox
      ? "Company mailboxes are outside this tool's scope."
      : undefined,
    endsAt: new Date(session.endsAt).toISOString(),
    hasCompanyMailbox: session.hasCompanyMailbox,
    lastRenewalAt:
      session.lastRenewalAt === null
        ? null
        : new Date(session.lastRenewalAt).toISOString(),
    next: expired ? importCommand : activeNext,
    signedInAt: new Date(session.signedInAt).toISOString(),
    state,
  };
};

export class Sessions {
  readonly #store: SessionStore;
  readonly #portal: Portal;

  constructor(store: SessionStore, portal: Portal) {
    this.#store = store;
    this.#portal = portal;
  }

  status() {
    const { session, ended } = this.#store.status();
    return status(session, ended);
  }

  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Validate data received at the JSON boundary.
  async import(raw: unknown) {
    const cookies = importCookies(raw);
    const started = Date.now();
    const cookieExpiry = cookieEnd(cookies);
    return await this.#store.change(async () => {
      const signal = AbortSignal.timeout(authTimeout);
      const dashboard = await cookieSignIn(
        this.#portal,
        "dashboard",
        cookies,
        signal
      );
      if (dashboard.kind === "sign_in") {
        throw cookiesRefused();
      }
      if (dashboard.kind !== "ok") {
        throw unavailable(importCommand);
      }
      const replacement = await completeSignIn(
        this.#portal,
        dashboard.tokens,
        cookies,
        started,
        cookieExpiry,
        signal
      );
      return {
        newGeneration: true,
        replacement,
        result: status(replacement, null),
      };
    });
  }

  async installSignIn(
    replacement: Session,
    generation: number,
    signal: AbortSignal
  ) {
    return await this.#store.change((current) => {
      const endedWhileWaiting =
        current.generation === generation + 1 &&
        current.session === null &&
        (current.ended === "expired" || current.ended === "refused");
      if (current.generation !== generation && !endedWhileWaiting) {
        throw new CliError(
          "SESSION_CHANGED",
          "The saved session changed during QR sign-in.",
          statusCommand
        );
      }
      return {
        newGeneration: true,
        replacement,
        result: status(replacement, null),
      };
    }, signal);
  }

  async logout() {
    const confirmed = await this.#store.change(async ({ session }) => {
      if (!session) {
        return {
          ended: "logout",
          newGeneration: true,
          replacement: null,
          result: "already_signed_out",
        };
      }
      const ended = await serverLogout(
        this.#portal,
        session.tokens,
        session.mailbox,
        session.cookies,
        AbortSignal.timeout(authTimeout)
      );
      return {
        ended: "logout",
        newGeneration: true,
        replacement: null,
        result: ended ? "confirmed" : "unconfirmed",
      };
    });
    if (confirmed === "unconfirmed") {
      throw logoutUnknown();
    }
    return { alive: false, server: confirmed, state: "signed_out" };
  }

  async #renew(session: Session): Promise<Renewal> {
    const signal = AbortSignal.timeout(authTimeout);
    const renewed = await refresh(this.#portal, session.tokens, signal);
    const cookies = session.cookies.map((cookie) => ({ ...cookie }));
    const fallback =
      renewed.kind === "ok"
        ? renewed
        : await cookieSignIn(
            this.#portal,
            "app",
            cookies,
            signal,
            session.mailbox.address
          );
    if (session.endsAt <= Date.now()) {
      return { kind: "expired" };
    }
    if (fallback.kind === "ok") {
      return {
        kind: "ok",
        session: {
          ...session,
          cookies,
          lastRenewalAt: Math.max(Date.now(), (session.lastRenewalAt ?? 0) + 1),
          tokens: fallback.tokens,
        },
      };
    }
    return {
      kind:
        renewed.kind === "invalid_grant" && fallback.kind === "sign_in"
          ? "refused"
          : "outage",
    };
  }

  saved() {
    return this.#store.status();
  }

  async renewIfDue(): Promise<Renewal> {
    const snapshot = this.#store.status();
    if (!snapshot.session) {
      return { kind: snapshot.ended ?? "absent" };
    }
    if (
      snapshot.session.endsAt > Date.now() &&
      renewalDueAt(snapshot.session) > Date.now()
    ) {
      return { kind: "ok", session: snapshot.session };
    }
    return await this.#store.change<Renewal>(async (current) => {
      const { session } = current;
      if (!session) {
        return { result: { kind: current.ended ?? "absent" } };
      }
      if (session.endsAt <= Date.now()) {
        return {
          ended: "expired",
          newGeneration: true,
          replacement: null,
          result: { kind: "expired" },
        };
      }
      if (
        renewalDueAt(session) > Date.now() ||
        ((current.generation !== snapshot.generation ||
          session.lastRenewalAt !== snapshot.session?.lastRenewalAt) &&
          session.tokens.accessEndsAt > Date.now())
      ) {
        return { result: { kind: "ok", session } };
      }
      const result = await this.#renew(session);
      if (result.kind === "ok") {
        return { replacement: result.session, result };
      }
      if (result.kind === "expired" || result.kind === "refused") {
        return {
          ended: result.kind,
          newGeneration: true,
          replacement: null,
          result,
        };
      }
      return { result };
    });
  }

  async forLetters(recovery: string): Promise<Session> {
    const renewed = await this.renewIfDue();
    if (renewed.kind === "ok") {
      return renewed.session;
    }
    if (renewed.kind === "outage") {
      throw unavailable(recovery);
    }
    throw requireSignIn(renewed.kind === "logout" ? "absent" : renewed.kind);
  }
}

export const stateFailure = (): CliError =>
  new CliError(
    "LOCAL_STATE_ERROR",
    "Could not read the input, session or output files.",
    statusCommand
  );
