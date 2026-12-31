import { sameTarget } from "./identity.ts";
import { signInOrigins } from "./protocol.ts";
import { automatic, redirection } from "./qr-chain.ts";
import { chooseOption, offersChoice } from "./qr-choice.ts";
import type { Choice } from "./qr-choice.ts";
import { QrError, qrInvalid } from "./qr-diagnostics.ts";
import { formDetails, readFormPage, submitRequest } from "./qr-forms.ts";
import type { FormPage } from "./qr-forms.ts";
import { qrRequestName, qrRoute } from "./qr-routes.ts";
import type { QrRequest } from "./qr-routes.ts";
import type { QrTransport } from "./qr-transport.ts";

interface ReturnChoice {
  id?: string;
  ask: (options: Choice[]) => Promise<string | null>;
}

const returnForm = async (
  qr: QrTransport,
  page: FormPage,
  choice: ReturnChoice
): Promise<QrRequest> => {
  const { url } = page.request;
  if (url.origin === signInOrigins.epuap) {
    const choices = page.forms.filter((form) => {
      const proposed = submitRequest(form, url);
      return (
        offersChoice(form) &&
        proposed !== undefined &&
        qrRoute(proposed, "return") !== null
      );
    });
    if (choices.length === 1) {
      const [form] = choices;
      let fields: URLSearchParams;
      try {
        fields = await chooseOption(form, choice.id, choice.ask);
      } catch (error) {
        if (error instanceof QrError) {
          throw new QrError(
            error.code,
            error.message,
            `${error.reason} ${formDetails(page)}`,
            error.step
          );
        }
        throw error;
      }
      return (
        submitRequest(form, url, fields) ??
        qr.refuse(
          "choice",
          `Could not submit the choice form; ${formDetails(page)}`,
          page.request,
          page.status
        )
      );
    }
    if (choices.length > 1) {
      throw qrInvalid(
        `Several allowed forms offer choices: ${formDetails(page)}`,
        "choice"
      );
    }
  }
  return automatic(qr, page, "return");
};

// oxlint-disable no-await-in-loop -- Follow each response to the next permitted return hop.
export const resumeGovernment = async (
  qr: QrTransport,
  request: QrRequest,
  target: URL,
  choice: ReturnChoice,
  signal: () => AbortSignal
): Promise<URL> => {
  let next = request;
  for (let hop = 0; hop < 24; hop += 1) {
    const response = await qr.send(next, "return", signal());
    const redirectTo = await redirection(qr, response, next, "return");
    if (redirectTo) {
      if (sameTarget(redirectTo.url, target)) {
        return redirectTo.url;
      }
      if (!qrRoute(redirectTo, "return")) {
        return qr.refuse(
          "return",
          "Return redirect outside the HTTPS path allowlist",
          redirectTo,
          response.status
        );
      }
      next = redirectTo;
    } else {
      next = await returnForm(
        qr,
        await readFormPage(response, next, "return"),
        choice
      );
    }
  }
  throw qrInvalid(
    `Post-scan redirect limit reached: ${qrRequestName(next)}`,
    "return"
  );
};
// oxlint-enable no-await-in-loop
