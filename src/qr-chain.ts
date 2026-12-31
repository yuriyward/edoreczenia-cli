import { sameTarget } from "./identity.ts";
import {
  identifier,
  json,
  origins,
  record,
  signInOrigins,
} from "./protocol.ts";
import { qrInvalid } from "./qr-diagnostics.ts";
import type { QrStep } from "./qr-diagnostics.ts";
import {
  automaticForm,
  formDetails,
  isDashboardDecision,
  readFormPage,
  submitRequest,
} from "./qr-forms.ts";
import type { FormPage } from "./qr-forms.ts";
import { qrPaths, qrRequestName, qrRoute } from "./qr-routes.ts";
import type { QrRequest } from "./qr-routes.ts";
import type { QrTransport } from "./qr-transport.ts";

const governmentPage = new URL(
  qrPaths.governmentLogin,
  signInOrigins.government
);
const mobilePage = new URL("/", signInOrigins.mobile);
const samlRequest = new URL(qrPaths.samlRequest, signInOrigins.government);
const epuapContext = new URL(qrPaths.context, signInOrigins.epuap);
const mobileSso = new URL(qrPaths.mobileLogin, mobilePage);

const landing = async (
  response: Response,
  request: QrRequest,
  step: QrStep
): Promise<void> => {
  await response.body?.cancel();
  if (response.status !== 200) {
    throw qrInvalid(
      `Expected an HTTP 200 landing page: ${qrRequestName(request, response.status)}`,
      step
    );
  }
};

export const redirection = async (
  qr: QrTransport,
  response: Response,
  request: QrRequest,
  step: QrStep
): Promise<QrRequest | undefined> => {
  const { status } = response;
  if (![301, 302, 303, 307, 308].includes(status)) {
    return undefined;
  }
  const location = response.headers.get("location");
  const url = location === null ? null : URL.parse(location, request.url);
  await response.body?.cancel();
  if (!url) {
    throw qrInvalid(
      `Redirect missing a valid Location: ${qrRequestName(request, status)}`,
      step
    );
  }
  if (request.fields && [307, 308].includes(status)) {
    const next = { ...request, url };
    if (step === "entry" || step === "provider") {
      return qr.refuse(
        step,
        "Pre-scan redirect attempted to repeat a form POST",
        next,
        status
      );
    }
    return next;
  }
  return { referer: request.url, url };
};

export const automatic = (
  qr: QrTransport,
  page: FormPage,
  step: QrStep,
  expected?: URL
): QrRequest => {
  if (isDashboardDecision(page)) {
    throw qrInvalid(
      `The dashboard decision requires a person: ${formDetails(page)}`,
      step
    );
  }
  const candidates = page.forms
    .filter((form) => automaticForm(form, page.request.url))
    .flatMap((form) => submitRequest(form, page.request.url) ?? []);
  const allowed = candidates.filter(
    (request) =>
      (!expected || sameTarget(request.url, expected)) &&
      qrRoute(request, step) !== null
  );
  if (allowed.length === 1) {
    return allowed[0];
  }
  const details = formDetails(page);
  if (allowed.length === 0 && candidates.length === 1) {
    return qr.refuse(
      step,
      `Automatic form target or fields outside the allowlist; ${details}`,
      candidates[0],
      page.status
    );
  }
  if (allowed.length !== 0 || step === "return" || page.forms.length === 0) {
    throw qrInvalid(`Expected one allowed automatic form: ${details}`, step);
  }
  return qr.refuse(
    step,
    `No allowed form without interactive inputs; ${details}`,
    page.request,
    page.status
  );
};

const entryPages = [
  new URL(qrPaths.broker, origins.dashboard),
  new URL(qrPaths.epuapLogin, signInOrigins.epuap),
  epuapContext,
  governmentPage,
];

// oxlint-disable no-await-in-loop -- A redirect or a form supplies the next sign-in request.
export const startGovernment = async (
  qr: QrTransport,
  authorize: URL,
  signal: AbortSignal
): Promise<void> => {
  let request: QrRequest = { url: authorize };
  for (let hop = 0; hop < 12; hop += 1) {
    const response = await qr.send(request, "entry", signal);
    const next = await redirection(qr, response, request, "entry");
    if (next) {
      if (!entryPages.some((page) => sameTarget(next.url, page))) {
        return qr.refuse(
          "entry",
          "Unexpected pre-scan redirect",
          next,
          response.status
        );
      }
      request = next;
    } else if (sameTarget(request.url, governmentPage)) {
      await landing(response, request, "entry");
      return;
    } else {
      const page = await readFormPage(response, request, "entry");
      if (!sameTarget(request.url, epuapContext)) {
        return qr.refuse(
          "entry",
          "Unexpected pre-scan form source",
          request,
          response.status
        );
      }
      request = automatic(qr, page, "entry", samlRequest);
    }
  }
  throw qrInvalid(
    `Pre-scan redirect limit reached: ${qrRequestName(request)}`,
    "entry"
  );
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
  const response = await qr.send(request, "entries", signal);
  const entries = record(await json(response)).mainEntries;
  const details = qrRequestName(request, response.status);
  if (response.status !== 200 || !Array.isArray(entries)) {
    throw qrInvalid(`Expected a login entries array: ${details}`, "entries");
  }
  const enabled = entries
    .map(record)
    .filter(
      ({ type, disabled }) =>
        type === "MOBILE_ID" && (disabled === false || disabled === undefined)
    );
  const id = enabled[0]?.identityProviderId;
  if (enabled.length !== 1 || !identifier(id)) {
    throw qrInvalid(
      `Expected one enabled mObywatel provider: ${details}`,
      "entries"
    );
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
  const providerRequest = {
    fields: new URLSearchParams(),
    referer: governmentPage,
    url,
  };
  const provider = await qr.send(providerRequest, "provider", signal);
  const request = automatic(
    qr,
    await readFormPage(provider, providerRequest, "provider"),
    "provider",
    mobileSso
  );
  const response = await qr.send(request, "provider", signal);
  const destination = await redirection(qr, response, request, "provider");
  if (!destination) {
    throw qrInvalid(
      `Expected a redirect to the mObywatel landing page: ${qrRequestName(request, response.status)}`,
      "provider"
    );
  }
  if (!sameTarget(destination.url, mobilePage)) {
    return qr.refuse(
      "provider",
      "Unexpected mObywatel landing target",
      destination,
      response.status
    );
  }
  await landing(
    await qr.send(destination, "provider", signal),
    destination,
    "provider"
  );
};
