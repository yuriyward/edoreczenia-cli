import { createHash } from "node:crypto";

import { qrCommand } from "./errors.ts";
import { attribute, elements, fieldName, kindOf, labelOf } from "./qr-forms.ts";
import type { Element, QrForm } from "./qr-forms.ts";
import { qrError, qrInvalid } from "./qr-routes.ts";

export interface Choice {
  id: string;
  label: string;
}

interface Candidate extends Choice {
  name: string;
  value: string;
  personal: boolean;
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
    throw qrInvalid();
  }
  const key = visibleLabel.toLowerCase();
  return {
    id: createHash("sha256").update(key).digest("hex").slice(0, 24),
    label: visibleLabel,
    name: fieldName(field),
    personal: personalLabels.has(key),
    value,
  };
};

const enabled = (control: Element): boolean =>
  attribute(control, "disabled") === undefined;

const selectOptions = (select: Element, form: QrForm): Candidate[] => {
  if (attribute(select, "multiple") !== undefined) {
    throw qrInvalid();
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
  if (fields.length === 0 && submits.length > 0) {
    return submits.map((option) => candidate(option, option, form));
  }
  if (submits.length > 1 || fields.length === 0) {
    throw qrInvalid();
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
  throw qrInvalid();
};

const checkVisible = (form: QrForm): void => {
  const overrides = ["formaction", "formmethod", "formenctype", "formtarget"];
  if (
    form.visible.some(
      (node) =>
        !["submit", "select", "radio"].includes(kindOf(node)) ||
        overrides.some((key) => attribute(node, key) !== undefined)
    )
  ) {
    throw qrInvalid();
  }
};

const selectionFields = (
  form: QrForm,
  selected: Candidate,
  submit?: Element
) => {
  const fields = new URLSearchParams(form.hidden);
  if (fields.has(selected.name)) {
    throw qrInvalid();
  }
  fields.set(selected.name, selected.value);
  if (submit && attribute(submit, "name") !== undefined) {
    const name = fieldName(submit);
    if (fields.has(name)) {
      throw qrInvalid();
    }
    fields.set(name, attribute(submit, "value") ?? "");
  }
  return { choice: selected.name, fields };
};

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

export const chooseOption = async (
  form: QrForm,
  choice: string | undefined,
  ask: (options: Choice[]) => Promise<void>
): Promise<{ fields: URLSearchParams; choice: string }> => {
  checkVisible(form);
  const submits = form.visible.filter(
    (node) => kindOf(node) === "submit" && enabled(node)
  );
  const fields = form.visible.filter(
    (node) => kindOf(node) !== "submit" && enabled(node)
  );
  const options = optionsFor(form, fields, submits);
  if (
    options.length === 0 ||
    new Set(options.map(({ id }) => id)).size !== options.length
  ) {
    throw qrInvalid();
  }
  const selected = selectCandidate(options, choice);
  if (!selected) {
    await ask(options.map(({ id, label }) => ({ id, label })));
    throw qrError(
      "CHOICE_NEEDED",
      "Select an option by its id on a fresh QR sign-in.",
      `${qrCommand} --choose <id>`
    );
  }
  return selectionFields(
    form,
    selected,
    fields.length > 0 ? submits[0] : undefined
  );
};
