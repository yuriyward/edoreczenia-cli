import { allOrigins, identifier, oidcPath, realmPath } from "./protocol.ts";
import { fieldNames } from "./qr-diagnostics.ts";
import type { QrStep } from "./qr-diagnostics.ts";

export const qrPaths = {
  authorize: `${oidcPath}/auth`,
  broker: `${realmPath}/broker/mlpz/login`,
  callback: `${realmPath}/broker/mlpz/endpoint`,
  context: "/mlpz/context",
  entries: "/web/api/login-entries",
  epuapLogin: "/mlpz/login",
  governmentLogin: "/login/login",
  info: "/statuswebsocket/info",
  mobileLogin: "/sso",
  picture: "/api/login/auth/qr-code",
  provider: "/web/api/identity-providers/",
  samlArtifact: "/login/SingleSignOnClientService",
  samlRequest: "/login/SingleSignOnService",
};

export interface QrRequest {
  url: URL;
  referer?: URL;
  fields?: URLSearchParams;
}

const only = (params: URLSearchParams, ...names: string[]): boolean =>
  [...params.keys()].every(
    (key) => names.includes(key) && params.getAll(key).length === 1
  );
const exact = (params: URLSearchParams, ...names: string[]): boolean =>
  params.size === names.length && only(params, ...names);

const authorize = (query: URLSearchParams): boolean =>
  query.get("client_id") === "edor-dashboard" &&
  query.get("kc_idp_hint") === "mlpz" &&
  exact(
    query,
    "client_id",
    "code_challenge",
    "code_challenge_method",
    "kc_idp_hint",
    "nonce",
    "redirect_uri",
    "response_type",
    "scope",
    "state"
  );

const dashboard = ({ url, fields }: QrRequest): boolean => {
  if (fields) {
    return false;
  }
  if (url.pathname === qrPaths.authorize) {
    return authorize(url.searchParams);
  }
  return (
    url.pathname === qrPaths.broker &&
    only(url.searchParams, "session_code", "client_id", "tab_id", "client_data")
  );
};

const epuap = ({ url, fields }: QrRequest): boolean =>
  fields === undefined &&
  [qrPaths.epuapLogin, qrPaths.context].includes(url.pathname) &&
  only(url.searchParams, "ORIGIN");

const providerPath =
  /^\/web\/api\/identity-providers\/(?<provider>[^/]+)\/authenticate$/u;

const government = ({ url, fields }: QrRequest): boolean => {
  if (url.pathname === qrPaths.governmentLogin) {
    return !fields && only(url.searchParams, "ssot");
  }
  if (url.search) {
    return false;
  }
  if (url.pathname === qrPaths.entries) {
    return fields === undefined;
  }
  if (url.pathname === qrPaths.samlRequest) {
    return fields?.getAll("SAMLRequest").length === 1;
  }
  return (
    identifier(providerPath.exec(url.pathname)?.groups?.provider) &&
    fields?.size === 0
  );
};

const mobile = ({ url, fields }: QrRequest): boolean => {
  const { pathname, searchParams } = url;
  if (pathname === qrPaths.info) {
    return (
      !fields &&
      exact(searchParams, "t") &&
      /^\d+$/u.test(searchParams.get("t") ?? "")
    );
  }
  if (url.search) {
    return false;
  }
  if (pathname === qrPaths.mobileLogin) {
    return fields !== undefined;
  }
  return !fields && ["/", qrPaths.picture].includes(pathname);
};

const postScanPaths = {
  dashboard: [`${realmPath}/broker/`, `${realmPath}/login-actions/`],
  epuap: ["/mlpz/"],
  government: ["/login/"],
  mobile: [],
};

const canonicalPath = (pathname: string): string => {
  if (pathname === "/" || Object.values(qrPaths).includes(pathname)) {
    return pathname;
  }
  if (providerPath.test(pathname)) {
    return `${qrPaths.provider}<id>/authenticate`;
  }
  const prefix = Object.values(postScanPaths)
    .flat()
    .find((item) => pathname.startsWith(item));
  return prefix === undefined ? "/<path>" : `${prefix}<path>`;
};

export const qrRequestName = (
  { url, fields }: QrRequest,
  status?: number
): string => {
  const allowed = Object.values(allOrigins).some(
    (origin) => new URL(origin).hostname === url.hostname
  );
  const target = allowed
    ? `${url.hostname} ${canonicalPath(url.pathname)}`
    : "<unlisted-host> /<path>";
  const http = status === undefined ? "" : ` HTTP ${status}`;
  const form =
    fields === undefined ? "" : ` fields [${fieldNames(fields.keys())}]`;
  return `${fields ? "POST" : "GET"} ${target}${http}${form}`;
};

const checks = { dashboard, epuap, government, mobile };

export const qrRoute = (request: QrRequest, step: QrStep) => {
  const { url, fields } = request;
  if (url.username || url.password || url.hash) {
    return null;
  }
  for (const host of ["dashboard", "epuap", "government", "mobile"] as const) {
    if (url.origin === allOrigins[host]) {
      let allowed = false;
      if (step === "return") {
        allowed = postScanPaths[host].some((prefix) =>
          url.pathname.startsWith(prefix)
        );
      } else if (step === "confirmation") {
        allowed =
          host === "government" &&
          url.pathname.startsWith("/login/") &&
          fields !== undefined &&
          exact(fields, "SAMLart");
      } else {
        allowed = checks[host](request);
      }
      if (allowed) {
        return { host, path: canonicalPath(url.pathname) };
      }
      return null;
    }
  }
  return null;
};
