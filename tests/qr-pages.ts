import { origins, signInOrigins } from "../src/protocol.ts";
import { qrPaths } from "../src/qr-routes.ts";

export const sampleArtifact = "sample-artifact-secret-01";
export const mobileCookie = "sample-mobile-cookie-secret";
export const privatePage = "sample-private-error-page";
export const target = (path: string, origin: string) => new URL(path, origin);
export const html = (body: string) =>
  new Response(body, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });

export const hidden = (name: string, value: string) =>
  `<input type="HIDDEN" name="${name}" value="${value}">`;
export const form = (action: URL, fields: string) =>
  html(`<form method="POST" action="${action}">${fields}</form>`);

export const epuap = target(qrPaths.context, signInOrigins.epuap);
export const endpoint = target(qrPaths.callback, origins.dashboard);

export const problem = () =>
  html(`<main>${privatePage} ${sampleArtifact} ${mobileCookie}</main>`);

export interface ChoicePage {
  type: "radio" | "select" | "buttons";
  labels: string[];
  reverse?: boolean;
}

export const choiceForm = (
  { type, labels, reverse }: ChoicePage,
  issue: number
): Response => {
  const values = labels.map((label, index) => ({
    label,
    value: `selection-${issue}-${index}`,
  }));
  if (reverse === true) {
    values.reverse();
  }
  const state = hidden("RelayState", "sample-choice-state");
  switch (type) {
    case "radio": {
      return form(
        epuap,
        `${
          state +
          values
            .map(
              ({ label, value }) =>
                `<label><input type="radio" name="context" value="${value}">${label}</label>`
            )
            .join("")
        }<button>Continue</button>`
      );
    }
    case "select": {
      return form(
        epuap,
        `${state}<select name="context"><option value="">Select</option>${values
          .map(
            ({ label, value }) => `<option value="${value}">${label}</option>`
          )
          .join("")}</select><button>Continue</button>`
      );
    }
    case "buttons": {
      return form(
        epuap,
        state +
          values
            .map(
              ({ label, value }) =>
                `<button name="context" value="${value}">${label}</button>`
            )
            .join("")
      );
    }
    default: {
      throw new Error("Unsupported synthetic choice.");
    }
  }
};
