import { CliError, qrCommand } from "./errors.ts";
import { allOrigins, identifier, oidcPath, realmPath } from "./protocol.ts";

export const qrPaths = {
  authorize: `${oidcPath}/auth`,
  broker: `${realmPath}/broker/mlpz/login`,
  callback: `${realmPath}/broker/mlpz/endpoint`,
  context: "/mlpz/context",
  entries: "/web/api/login-entries",
  governmentLogin: "/login/login",
  info: "/statuswebsocket/info",
  mobileLogin: "/sso",
  picture: "/api/login/auth/qr-code",
  provider: "/web/api/identity-providers/",
  samlArtifact: "/login/SingleSignOnClientService",
  samlRequest: "/login/SingleSignOnService",
};

export const qrError = (
  code: string,
  message: string,
  next = qrCommand
): CliError => new CliError(code, message, next);

export const qrDenied = (): never => {
  throw qrError(
    "REQUEST_NOT_ALLOWED",
    "The QR sign-in route refused a request."
  );
};

export const qrInvalid = (): CliError =>
  qrError(
    "SIGN_IN_RESPONSE",
    "The portal returned an unsupported sign-in response."
  );

export interface QrRequest {
  url: URL;
  referer?: URL;
  fields?: URLSearchParams;
  choice?: string;
}

const only = (params: URLSearchParams, ...names: string[]): boolean =>
  [...params.keys()].every(
    (key) => names.includes(key) && params.getAll(key).length === 1
  );

const exact = (params: URLSearchParams, ...names: string[]): boolean =>
  params.size === names.length && only(params, ...names);

const samlReply = (fields: URLSearchParams): boolean =>
  (fields.has("SAMLResponse") && only(fields, "SAMLResponse", "RelayState")) ||
  (fields.has("SAMLart") && only(fields, "SAMLart", "RelayState"));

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

const dashboard = ({ url, fields }: QrRequest): string | undefined => {
  const { pathname, searchParams } = url;
  switch (pathname) {
    case qrPaths.authorize: {
      return !fields && authorize(searchParams) ? pathname : undefined;
    }
    case qrPaths.broker: {
      return !fields &&
        only(searchParams, "session_code", "client_id", "tab_id", "client_data")
        ? pathname
        : undefined;
    }
    case qrPaths.callback: {
      return (
        fields ? !url.search && samlReply(fields) : samlReply(searchParams)
      )
        ? pathname
        : undefined;
    }
    default: {
      return undefined;
    }
  }
};

const epuap = ({ url, fields, choice }: QrRequest): string | undefined => {
  if (
    url.pathname === "/mlpz/login" &&
    !fields &&
    only(url.searchParams, "ORIGIN")
  ) {
    return url.pathname;
  }
  if (url.pathname !== qrPaths.context || !only(url.searchParams, "ORIGIN")) {
    return undefined;
  }
  if (
    !fields ||
    samlReply(fields) ||
    (choice !== undefined && fields.has(choice))
  ) {
    return url.pathname;
  }
  return undefined;
};

const government = ({ url, fields }: QrRequest): string | undefined => {
  const { pathname, searchParams } = url;
  if (pathname === qrPaths.governmentLogin) {
    return !fields && only(searchParams, "ssot") ? pathname : undefined;
  }
  if (url.search) {
    return undefined;
  }
  switch (pathname) {
    case qrPaths.entries: {
      return fields ? undefined : pathname;
    }
    case qrPaths.samlRequest: {
      return fields && exact(fields, "SAMLRequest") ? pathname : undefined;
    }
    case qrPaths.samlArtifact: {
      return fields && exact(fields, "SAMLart") ? pathname : undefined;
    }
    default: {
      const match =
        /^\/web\/api\/identity-providers\/(?<provider>[^/]+)\/authenticate$/u.exec(
          pathname
        );
      return identifier(match?.groups?.provider) && fields?.size === 0
        ? `${qrPaths.provider}<id>/authenticate`
        : undefined;
    }
  }
};

const mobile = ({ url, fields }: QrRequest): string | undefined => {
  const { pathname, searchParams } = url;
  if (pathname === qrPaths.info) {
    return !fields &&
      exact(searchParams, "t") &&
      /^\d+$/u.test(searchParams.get("t") ?? "")
      ? pathname
      : undefined;
  }
  if (url.search) {
    return undefined;
  }
  if (pathname === qrPaths.mobileLogin) {
    return fields &&
      exact(fields, "postLocationUrl", "redirectLocationUrl", "SAMLRequest")
      ? pathname
      : undefined;
  }
  return !fields && ["/", qrPaths.picture].includes(pathname)
    ? pathname
    : undefined;
};

export const qrRoute = (request: QrRequest) => {
  const { url } = request;
  if (url.username || url.password || url.hash) {
    return qrDenied();
  }
  const routes = { dashboard, epuap, government, mobile };
  for (const host of ["dashboard", "epuap", "government", "mobile"] as const) {
    if (url.origin === allOrigins[host]) {
      const path = routes[host](request) ?? qrDenied();
      return { host, path };
    }
  }
  return qrDenied();
};
