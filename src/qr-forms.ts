import { parse } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";

import { origins, realmPath, signInOrigins } from "./protocol.ts";
import { fieldNames, qrInvalid } from "./qr-diagnostics.ts";
import type { QrStep } from "./qr-diagnostics.ts";
import { qrRequestName } from "./qr-routes.ts";
import type { QrRequest } from "./qr-routes.ts";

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

export const enabled = (control: Element): boolean => {
  for (
    let node: Node | null = control;
    node;
    node = "parentNode" in node ? node.parentNode : null
  ) {
    if (
      "tagName" in node &&
      (node === control || ["fieldset", "optgroup"].includes(node.tagName)) &&
      attribute(node, "disabled") !== undefined
    ) {
      return false;
    }
  }
  return true;
};

export const fieldName = (element: Element): string => {
  const name = attribute(element, "name");
  if (name === undefined || name === "") {
    throw qrInvalid("A selected choice control has no field name.", "choice");
  }
  return name;
};

export interface QrForm {
  action?: URL;
  method?: "GET" | "POST";
  hidden: URLSearchParams;
  visible: Element[];
  labels: Element[];
}

export interface FormPage {
  forms: QrForm[];
  request: QrRequest;
  status: number;
}

const formMethod = (form: Element): QrForm["method"] => {
  const method = attribute(form, "method")?.trim().toLowerCase() ?? "get";
  const encoding = attribute(form, "enctype")?.trim().toLowerCase();
  if (method === "get") {
    return "GET";
  }
  if (
    method === "post" &&
    (encoding === undefined || encoding === "application/x-www-form-urlencoded")
  ) {
    return "POST";
  }
  return undefined;
};

const belongsTo = (control: Element, form: Element): boolean => {
  const owner = attribute(control, "form");
  return owner === undefined || owner === attribute(form, "id");
};

const parseForm = (
  form: Element,
  labels: Element[],
  base: URL,
  from: URL
): QrForm => {
  const controls = elements(form).filter(
    (node) =>
      ["input", "select", "button", "textarea", "object", "keygen"].includes(
        node.tagName
      ) &&
      enabled(node) &&
      belongsTo(node, form)
  );
  const hidden = new URLSearchParams();
  const visible: Element[] = [];
  for (const control of controls) {
    if (kindOf(control) === "hidden") {
      const name = attribute(control, "name");
      if (name !== undefined && name !== "") {
        hidden.append(name, attribute(control, "value") ?? "");
      }
    } else {
      visible.push(control);
    }
  }
  const action = attribute(form, "action")?.trim() ?? "";
  return {
    action: action === "" ? from : (URL.parse(action, base) ?? undefined),
    hidden,
    labels,
    method: formMethod(form),
    visible,
  };
};

export const readFormPage = async (
  response: Response,
  request: QrRequest,
  step: QrStep
): Promise<FormPage> => {
  const contentType = response.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  const { status } = response;
  const target = qrRequestName(request, status);
  if (status !== 200 || contentType !== "text/html") {
    await response.body?.cancel();
    throw qrInvalid(`Expected an HTTP 200 HTML form page: ${target}`, step);
  }
  const body = await response.text().catch(() => {
    throw qrInvalid(`Could not read the HTML form page: ${target}`, step);
  });
  const page = elements(parse(body));
  const baseTag = page.find(
    (node) => node.tagName === "base" && attribute(node, "href") !== undefined
  );
  const base =
    baseTag === undefined
      ? request.url
      : (URL.parse(attribute(baseTag, "href") ?? "", request.url) ??
        request.url);
  const labels = page.filter((node) => node.tagName === "label");
  const forms = page
    .filter((node) => node.tagName === "form")
    .map((form) => parseForm(form, labels, base, request.url));
  return { forms, request, status };
};

const cancelWords = new Set(["cancel", "anuluj", "rezygnuj"]);

export const isCancel = (form: QrForm, control: Element): boolean => {
  const type = kindOf(control);
  if (type === "button" || type === "reset") {
    return true;
  }
  return (
    type === "submit" &&
    [
      attribute(control, "name"),
      attribute(control, "value"),
      labelOf(control, form.labels),
    ].some(
      (label) =>
        label !== undefined && cancelWords.has(label.trim().toLowerCase())
    )
  );
};

export const submitRequest = (
  form: QrForm,
  referer: URL,
  fields = form.hidden
): QrRequest | undefined => {
  if (!form.action || !form.method) {
    return undefined;
  }
  const url = new URL(form.action);
  if (form.method === "GET") {
    url.search = fields.toString();
    return { referer, url };
  }
  return { fields, referer, url };
};

export const formDetails = ({ forms, request, status }: FormPage): string => {
  const visible = forms.flatMap((form) => form.visible);
  const fields = forms.flatMap((form) => [
    ...form.hidden.keys(),
    ...form.visible.map((control) => attribute(control, "name") ?? ""),
  ]);
  const kinds = new Set(
    visible
      .map(kindOf)
      .map((kind) =>
        [
          "button",
          "submit",
          "checkbox",
          "radio",
          "select",
          "text",
          "password",
          "email",
          "number",
          "textarea",
          "reset",
          "file",
          "tel",
          "url",
          "search",
        ].includes(kind)
          ? kind
          : "<other>"
      )
  );
  return `${qrRequestName(request, status)}; ${forms.length} form(s), fields [${fieldNames(fields.filter(Boolean))}], controls [${[...kinds].join(", ")}]`;
};

export const isDashboardDecision = ({ forms, request }: FormPage): boolean =>
  request.url.origin === origins.dashboard &&
  request.url.pathname.startsWith(`${realmPath}/login-actions/`) &&
  forms.some((form) =>
    form.visible.some((control) => isCancel(form, control))
  ) &&
  forms.some((form) =>
    form.visible.some(
      (control) => kindOf(control) === "submit" && !isCancel(form, control)
    )
  );

export const automaticForm = (form: QrForm, source: URL): boolean => {
  const controls =
    source.origin === signInOrigins.epuap
      ? form.visible.filter((control) => !isCancel(form, control))
      : form.visible;
  return (
    controls.length === 0 ||
    (controls.length === 1 && kindOf(controls[0]) === "submit")
  );
};
