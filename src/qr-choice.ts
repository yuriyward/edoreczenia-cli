import { createHash } from "node:crypto";

import { qrError, qrInvalid } from "./qr-diagnostics.ts";
import {
  attribute,
  elements,
  enabled,
  fieldName,
  isCancel,
  kindOf,
  labelOf,
} from "./qr-forms.ts";
import type { Element, QrForm } from "./qr-forms.ts";

export interface Choice {
  id: string;
  label: string;
}

interface Candidate extends Choice {
  name: string;
  value: string;
  personal: boolean;
  submitter?: Element;
}

const personalLabels = new Set([
  "citizenentity",
  "individual",
  "konto osobiste",
  "osoba fizyczna",
  "osoba prywatna",
  "person",
  "personal",
  "personal account",
  "w imieniu własnym",
  "we własnym imieniu",
]);

const candidate = (
  option: Element,
  field: Element,
  form: QrForm
): Candidate => {
  const label = labelOf(option, form.labels);
  const value =
    attribute(option, "value") ??
    (option.tagName === "option" ? label : undefined);
  const visibleLabel =
    label === "" && kindOf(option) === "submit" ? value : label;
  if (
    visibleLabel === undefined ||
    visibleLabel === "" ||
    visibleLabel.length > 200 ||
    value === undefined
  ) {
    throw qrInvalid(
      "A choice has a missing or oversized label or no HTML value.",
      "choice"
    );
  }
  const key = visibleLabel.toLowerCase();
  return {
    id: createHash("sha256").update(key).digest("hex").slice(0, 24),
    label: visibleLabel.replaceAll(/\p{Nd}{6,}/gu, "••••••"),
    name: fieldName(field),
    personal: personalLabels.has(key),
    value,
  };
};

const selectOptions = (select: Element, form: QrForm): Candidate[] => {
  if (attribute(select, "multiple") !== undefined) {
    throw qrInvalid("The choice asks for multiple selections.", "choice");
  }
  return elements(select)
    .filter(
      (node) =>
        node.tagName === "option" &&
        enabled(node) &&
        attribute(node, "value") !== ""
    )
    .map((option) => candidate(option, select, form));
};

const optionsFor = (
  form: QrForm,
  fields: Element[],
  submits: Element[]
): Candidate[] => {
  if (fields.length === 0) {
    return submits.map((option) => ({
      ...candidate(option, option, form),
      submitter: option,
    }));
  }
  if (fields.length === 1 && kindOf(fields[0]) === "select") {
    return selectOptions(fields[0], form);
  }
  if (
    fields.every(
      (node) =>
        kindOf(node) === "radio" &&
        attribute(node, "name") === attribute(fields[0], "name")
    )
  ) {
    return fields.map((option) => candidate(option, option, form));
  }
  throw qrInvalid(
    "Expected one radio group or one select in the choice form.",
    "choice"
  );
};

const activeControls = (form: QrForm) =>
  form.visible.filter(
    (node) => kindOf(node) !== "checkbox" && !isCancel(form, node)
  );

export const offersChoice = (form: QrForm): boolean => {
  const active = activeControls(form);
  return (
    active.every((node) =>
      ["submit", "select", "radio"].includes(kindOf(node))
    ) &&
    (active.some((node) => kindOf(node) !== "submit") || active.length > 1)
  );
};

const overrides = ["formaction", "formmethod", "formenctype", "formtarget"];

const selectCandidate = (
  options: Candidate[],
  choice?: string
): Candidate | undefined => {
  if (choice !== undefined) {
    return options.find(({ id }) => id === choice);
  }
  const personal = options.filter((option) => option.personal);
  return personal.length === 1 ? personal[0] : undefined;
};

const fieldsFor = (
  form: QrForm,
  selected: Candidate,
  submit?: Element
): URLSearchParams => {
  if (submit && overrides.some((key) => attribute(submit, key) !== undefined)) {
    throw qrInvalid(
      "The choice submit button overrides the form target or encoding.",
      "choice"
    );
  }
  const body = new URLSearchParams(form.hidden);
  body.append(selected.name, selected.value);
  const name = selected.submitter
    ? undefined
    : submit && attribute(submit, "name");
  if (submit && name !== undefined && name !== "") {
    body.append(name, attribute(submit, "value") ?? "");
  }
  return body;
};

const choiceFields = (form: QrForm) => {
  const active = activeControls(form);
  const submits = active.filter((node) => kindOf(node) === "submit");
  const fields = active.filter((node) => kindOf(node) !== "submit");
  const options = optionsFor(form, fields, submits);
  if (
    options.length === 0 ||
    new Set(options.map(({ id }) => id)).size !== options.length
  ) {
    throw qrInvalid(
      "The choice form has no selectable options or has duplicate labels.",
      "choice"
    );
  }
  const [first] = submits;
  return { options, submit: fields.length > 0 ? first : undefined };
};

export const chooseOption = async (
  form: QrForm,
  choice: string | undefined,
  ask: (options: Choice[]) => Promise<string | null>
): Promise<URLSearchParams> => {
  const { options, submit } = choiceFields(form);
  const interactive = choice === "-";
  let selected = selectCandidate(options, interactive ? undefined : choice);
  if (!selected) {
    const answer = await ask(options.map(({ id, label }) => ({ id, label })));
    selected = options.find(({ id }) => id === answer);
  }
  if (!selected) {
    throw qrError(
      "CHOICE_NEEDED",
      "Select an option using its id from choice_needed.",
      interactive
        ? "Stdin ended or did not supply an offered option id."
        : "No single personal option or supplied id matched.",
      "choice"
    );
  }
  return fieldsFor(form, selected, submit ?? selected.submitter);
};
