import { parse } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";

import { qrInvalid } from "./qr-routes.ts";

type Node = DefaultTreeAdapterTypes.Node;
export type Element = DefaultTreeAdapterTypes.Element;

export const attribute = (element: Element, name: string): string | undefined =>
  element.attrs.find((item) => item.name === name)?.value;

export const elements = (node: Node): Element[] => {
  const children =
    "childNodes" in node ? node.childNodes.flatMap(elements) : [];
  return "tagName" in node ? [node, ...children] : children;
};

const textContent = (node: Node): string => {
  if ("value" in node) {
    return node.value;
  }
  return "childNodes" in node ? node.childNodes.map(textContent).join(" ") : "";
};

const normalizeLabel = (label: string): string =>
  label.normalize("NFC").trim().replaceAll(/\s+/gu, " ");

export const labelOf = (element: Element, labels: Element[]): string => {
  const id = attribute(element, "id");
  const label = labels.find(
    (item) =>
      (id !== undefined && attribute(item, "for") === id) ||
      elements(item).includes(element)
  );
  return normalizeLabel(
    (label ? textContent(label) : undefined) ??
      attribute(element, "aria-label") ??
      attribute(element, "label") ??
      (element.tagName === "input" ? "" : textContent(element))
  );
};

export const kindOf = (element: Element): string => {
  if (element.tagName === "input") {
    return attribute(element, "type")?.toLowerCase() ?? "text";
  }
  if (element.tagName === "button") {
    return attribute(element, "type")?.toLowerCase() ?? "submit";
  }
  return element.tagName;
};

export const fieldName = (element: Element): string => {
  const name = attribute(element, "name");
  if (
    name === undefined ||
    !/^[A-Za-z_][A-Za-z0-9_.:[\]-]{0,127}$/u.test(name) ||
    /password|passwd|passcode|(?:^|[_.:-])(?:pin|otp|code|pesel)(?:$|[_.:-])/iu.test(
      name
    )
  ) {
    throw qrInvalid();
  }
  return name;
};

export interface QrForm {
  action: URL;
  hidden: URLSearchParams;
  visible: Element[];
  labels: Element[];
}

const formTarget = (form: Element, from: URL): URL => {
  const target = URL.parse(attribute(form, "action") ?? from.href, from);
  const method = attribute(form, "method")?.trim().toLowerCase();
  const encoding = attribute(form, "enctype")?.trim().toLowerCase();
  if (
    !target ||
    method !== "post" ||
    (encoding !== undefined && encoding !== "application/x-www-form-urlencoded")
  ) {
    throw qrInvalid();
  }
  return target;
};

const formControls = (form: Element, page: Element[]): Element[] => {
  const fields = page.filter((node) =>
    ["input", "select", "button", "textarea", "object", "keygen"].includes(
      node.tagName
    )
  );
  const descendants = new Set(elements(form));
  if (
    fields.some(
      (node) => !descendants.has(node) || attribute(node, "form") !== undefined
    )
  ) {
    throw qrInvalid();
  }
  return fields;
};

export const readForm = async (
  response: Response,
  from: URL
): Promise<QrForm> => {
  const contentType = response.headers
    .get("content-type")
    ?.split(";")[0]
    .trim();
  if (response.status !== 200 || contentType !== "text/html") {
    await response.body?.cancel();
    throw qrInvalid();
  }
  const page = elements(parse(await response.text()));
  const forms = page.filter((node) => node.tagName === "form");
  if (
    forms.length !== 1 ||
    page.some(
      (node) =>
        node.tagName === "base" ||
        (node.tagName === "fieldset" &&
          attribute(node, "disabled") !== undefined)
    )
  ) {
    throw qrInvalid();
  }
  const [form] = forms;
  const action = formTarget(form, from);
  const hidden = new URLSearchParams();
  const visible: Element[] = [];
  for (const control of formControls(form, page)) {
    if (kindOf(control) === "hidden") {
      if (attribute(control, "disabled") === undefined) {
        hidden.append(fieldName(control), attribute(control, "value") ?? "");
      }
    } else {
      visible.push(control);
    }
  }
  return {
    action,
    hidden,
    labels: page.filter((node) => node.tagName === "label"),
    visible,
  };
};
