import { CliError, importCommand } from "./errors.ts";
import { origins, realmPath, record, signInOrigins } from "./protocol.ts";

export interface Cookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires?: number;
}

const domainRoot = new URL(origins.dashboard).hostname;
const required = ["KEYCLOAK_IDENTITY", "KEYCLOAK_SESSION", "AUTH_SESSION_ID"];
const signInHosts = new Set([
  ...Object.values(signInOrigins).map((origin) => new URL(origin).hostname),
  "epuap.gov.pl",
  "mobywatel.gov.pl",
]);

const portalDomain = (host: string): boolean =>
  host === domainRoot || host.endsWith(`.${domainRoot}`);

export const portalCookie = ({ domain }: Cookie): boolean =>
  portalDomain(domain.replace(/^\./u, ""));

const usable = (cookie: Cookie, url: URL, now = Date.now()): boolean => {
  const domain = cookie.domain.replace(/^\./u, "");
  const hostMatches =
    url.hostname === domain ||
    (cookie.domain.startsWith(".") && url.hostname.endsWith(`.${domain}`));
  const pathMatches =
    url.pathname === cookie.path ||
    url.pathname.startsWith(
      cookie.path.endsWith("/") ? cookie.path : `${cookie.path}/`
    );
  return (
    hostMatches &&
    pathMatches &&
    (cookie.expires === undefined || cookie.expires * 1000 > now)
  );
};

const parseCookie = (
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Validate data received at the JSON boundary.
  value: unknown,
  fromExport = false,
  signIn = false
): Cookie | undefined => {
  const { name, value: secret, domain, path, expires } = record(value);
  if (
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validate data received at the JSON boundary.
    typeof name !== "string" ||
    !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u.test(name) ||
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validate data received at the JSON boundary.
    typeof secret !== "string" ||
    !/^[\u0021\u0023-\u002B\u002D-\u003A\u003C-\u005B\u005D-\u007E]*$/u.test(
      secret
    ) ||
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validate data received at the JSON boundary.
    typeof domain !== "string" ||
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validate data received at the JSON boundary.
    typeof path !== "string" ||
    !path.startsWith("/")
  ) {
    return undefined;
  }
  const normalized = domain.toLowerCase();
  const host = normalized.replace(/^\./u, "");
  if (!portalDomain(host) && !(signIn && signInHosts.has(host))) {
    return undefined;
  }
  return {
    domain: normalized,
    expires:
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validate data received at the JSON boundary.
      typeof expires === "number" &&
      Number.isFinite(expires) &&
      expires >= (fromExport ? 1 : 0)
        ? expires
        : undefined,
    name,
    path,
    value: secret,
  };
};

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Validate data received at the JSON boundary.
export const importCookies = (raw: unknown, now = Date.now()): Cookie[] => {
  const input = Array.isArray(raw) ? raw : record(raw).cookies;
  const cookies = Array.isArray(input)
    ? input.flatMap((entry) => parseCookie(entry, true) ?? [])
    : [];
  const authPage = new URL(
    `${realmPath}/protocol/openid-connect/auth`,
    origins.dashboard
  );
  if (
    !required.every((name) =>
      cookies.some(
        (cookie) =>
          cookie.name === name &&
          cookie.value !== "" &&
          usable(cookie, authPage, now)
      )
    )
  ) {
    throw new CliError(
      "COOKIES_INCOMPLETE",
      `Export KEYCLOAK_IDENTITY, KEYCLOAK_SESSION and AUTH_SESSION_ID from the signed-in portal’s ${realmPath}/ sign-in path before closing the browser.`,
      importCommand
    );
  }
  return cookies;
};

export const cookieEnd = (cookies: Cookie[]): number => {
  const authPage = new URL(
    `${realmPath}/protocol/openid-connect/auth`,
    origins.dashboard
  );
  const match = cookies.filter(
    (cookie) => cookie.name === "KEYCLOAK_SESSION" && usable(cookie, authPage)
  );
  return Math.min(
    ...match.map((cookie) =>
      cookie.expires === undefined ? Infinity : cookie.expires * 1000
    )
  );
};

export const cookieHeader = (cookies: Cookie[], url: URL): string =>
  cookies
    .filter((cookie) => usable(cookie, url))
    .toSorted((left, right) => right.path.length - left.path.length)
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");

const responseCookie = (
  line: string,
  url: URL,
  signIn: boolean
): Cookie | undefined => {
  const [pair, ...attributes] = line.split(";").map((part) => part.trim());
  const separator = pair.indexOf("=");
  if (separator <= 0) {
    return undefined;
  }
  const attrs = new Map<string, string>();
  for (const attribute of attributes) {
    const index = attribute.indexOf("=");
    if (index > 0) {
      attrs.set(
        attribute.slice(0, index).toLowerCase(),
        attribute.slice(index + 1)
      );
    }
  }
  const domain = attrs.get("domain")?.replace(/^\./u, "").toLowerCase();
  if (
    domain !== undefined &&
    url.hostname !== domain &&
    !url.hostname.endsWith(`.${domain}`)
  ) {
    return undefined;
  }
  const age = attrs.get("max-age");
  const expires =
    age !== undefined && /^-?\d+$/u.test(age)
      ? Math.max(0, Date.now() / 1000 + Number(age))
      : Date.parse(attrs.get("expires") ?? "") / 1000;
  const path = attrs.get("path") ?? "";
  const defaultPath =
    url.pathname.slice(0, url.pathname.lastIndexOf("/")) || "/";
  return parseCookie(
    {
      domain: domain === undefined ? url.hostname : `.${domain}`,
      expires,
      name: pair.slice(0, separator),
      path: path.startsWith("/") ? path : defaultPath,
      value: pair.slice(separator + 1),
    },
    false,
    signIn
  );
};

export const updateCookies = (
  cookies: Cookie[],
  url: URL,
  lines: string[],
  signIn = false
): void => {
  for (const line of lines) {
    const cookie = responseCookie(line, url, signIn);
    if (!cookie) {
      continue;
    }
    const old = cookies.findIndex(
      (entry) =>
        entry.name === cookie.name &&
        entry.domain === cookie.domain &&
        entry.path === cookie.path
    );
    if (old !== -1) {
      cookies.splice(old, 1);
    }
    if (cookie.expires === undefined || cookie.expires * 1000 > Date.now()) {
      cookies.push(cookie);
    }
  }
};
