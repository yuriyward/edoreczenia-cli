import { redirect, sameTarget } from "./identity.ts";
import {
  identifier,
  json,
  origins,
  record,
  signInOrigins,
} from "./protocol.ts";
import { chooseOption } from "./qr-choice.ts";
import type { Choice } from "./qr-choice.ts";
import { readForm } from "./qr-forms.ts";
import type { QrForm } from "./qr-forms.ts";
import { qrDenied, qrInvalid, qrPaths } from "./qr-routes.ts";
import type { QrRequest } from "./qr-routes.ts";
import type { QrTransport } from "./qr-transport.ts";

const governmentPage = new URL(
  qrPaths.governmentLogin,
  signInOrigins.government
);
const mobilePage = new URL("/", signInOrigins.mobile);
const samlRequest = new URL(qrPaths.samlRequest, signInOrigins.government);
const epuapContext = new URL(qrPaths.context, signInOrigins.epuap);
const dashboardCallback = new URL(qrPaths.callback, origins.dashboard);

const landing = async (response: Response): Promise<void> => {
  await response.body?.cancel();
  if (response.status !== 200) {
    throw qrInvalid();
  }
};

const redirection = async (
  response: Response,
  request: QrRequest
): Promise<QrRequest | undefined> => {
  const target = redirect(response, request.url);
  if (!target) {
    return undefined;
  }
  await response.body?.cancel();
  if (request.fields && [307, 308].includes(response.status)) {
    return qrDenied();
  }
  return { referer: request.url, url: target };
};

const startForm = (form: QrForm, from: URL): QrRequest => {
  if (
    !sameTarget(from, epuapContext) ||
    !sameTarget(form.action, samlRequest) ||
    form.visible.length !== 0
  ) {
    return qrDenied();
  }
  return { fields: form.hidden, referer: from, url: form.action };
};

interface ReturnChoice {
  id?: string;
  ask: (options: Choice[]) => Promise<void>;
}

const returnForm = async (
  form: QrForm,
  from: URL,
  choice: ReturnChoice
): Promise<QrRequest> => {
  if (
    from.origin === signInOrigins.government
      ? !sameTarget(form.action, epuapContext)
      : !sameTarget(from, epuapContext) ||
        !(
          sameTarget(form.action, dashboardCallback) ||
          sameTarget(form.action, epuapContext)
        )
  ) {
    return qrDenied();
  }
  if (form.visible.length === 0) {
    return { fields: form.hidden, referer: from, url: form.action };
  }
  if (
    !sameTarget(from, epuapContext) ||
    !sameTarget(form.action, epuapContext)
  ) {
    return qrDenied();
  }
  return {
    ...(await chooseOption(form, choice.id, choice.ask)),
    referer: from,
    url: form.action,
  };
};

const entryPages = [
  new URL(qrPaths.broker, origins.dashboard),
  new URL("/mlpz/login", signInOrigins.epuap),
  epuapContext,
  governmentPage,
];

const returnGet = (url: URL): boolean =>
  [epuapContext, dashboardCallback, governmentPage].some((target) =>
    sameTarget(url, target)
  );

// oxlint-disable no-await-in-loop -- A redirect or a form supplies the next sign-in request.
export const startGovernment = async (
  qr: QrTransport,
  authorize: URL,
  signal: AbortSignal
): Promise<void> => {
  let request: QrRequest = { url: authorize };
  for (let hop = 0; hop < 12; hop += 1) {
    const response = await qr.send(request, signal);
    const next = await redirection(response, request);
    if (next) {
      if (!entryPages.some((page) => sameTarget(next.url, page))) {
        return qrDenied();
      }
      request = next;
    } else if (sameTarget(request.url, governmentPage)) {
      await landing(response);
      return;
    } else {
      request = startForm(await readForm(response, request.url), request.url);
    }
  }
  throw qrInvalid();
};

export const resumeGovernment = async (
  qr: QrTransport,
  request: QrRequest,
  target: URL,
  choice: ReturnChoice,
  signal: AbortSignal
): Promise<URL> => {
  let next = request;
  for (let hop = 0; hop < 12; hop += 1) {
    const response = await qr.send(next, signal);
    const redirectTo = await redirection(response, next);
    if (redirectTo) {
      if (sameTarget(redirectTo.url, target)) {
        return redirectTo.url;
      }
      if (!returnGet(redirectTo.url)) {
        return qrDenied();
      }
      next = redirectTo;
    } else {
      next = await returnForm(
        await readForm(response, next.url),
        next.url,
        choice
      );
    }
  }
  throw qrInvalid();
};
// oxlint-enable no-await-in-loop

const mobileProvider = async (
  qr: QrTransport,
  signal: AbortSignal
): Promise<string> => {
  const request = {
    referer: governmentPage,
    url: new URL(qrPaths.entries, signInOrigins.government),
  };
  const response = await qr.send(request, signal);
  const entries = record(await json(response)).mainEntries;
  if (response.status !== 200 || !Array.isArray(entries)) {
    throw qrInvalid();
  }
  const enabled = entries
    .map(record)
    .filter(
      ({ type, disabled }) =>
        type === "MOBILE_ID" && (disabled === false || disabled === undefined)
    );
  const id = enabled[0]?.identityProviderId;
  if (enabled.length !== 1 || !identifier(id)) {
    throw qrInvalid();
  }
  return id;
};

export const startMobile = async (
  qr: QrTransport,
  signal: AbortSignal
): Promise<void> => {
  const id = await mobileProvider(qr, signal);
  const url = new URL(
    `${qrPaths.provider}${id}/authenticate`,
    signInOrigins.government
  );
  const provider = await qr.send(
    { fields: new URLSearchParams(), referer: governmentPage, url },
    signal
  );
  const form = await readForm(provider, url);
  if (
    form.visible.length !== 0 ||
    !sameTarget(form.action, new URL(qrPaths.mobileLogin, mobilePage))
  ) {
    return qrDenied();
  }
  const request = { fields: form.hidden, referer: url, url: form.action };
  const destination = await redirection(
    await qr.send(request, signal),
    request
  );
  if (!destination || !sameTarget(destination.url, mobilePage)) {
    throw qrInvalid();
  }
  await landing(await qr.send(destination, signal));
};
