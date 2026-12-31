export const origins = {
  app: "https://ow.edoreczenia.gov.pl",
  dashboard: "https://edoreczenia.gov.pl",
};

export type PortalOrigin = keyof typeof origins;
export type Client = "dashboard" | "app";

export const governmentSignIn = "https://serwis.epuap.gov.pl";
export const signInOrigins = {
  epuap: governmentSignIn,
  government: "https://login.gov.pl",
  mobile: "https://login.mobywatel.gov.pl",
};
export type SignInOrigin = keyof typeof signInOrigins;
export type Origin = PortalOrigin | SignInOrigin;
export type BaseUrls = Readonly<
  Record<PortalOrigin, string> & Partial<Record<SignInOrigin, string>>
>;
export const allOrigins = { ...origins, ...signInOrigins };
export const realmPath = "/auth/realms/EDOR";
export const oidcPath = `${realmPath}/protocol/openid-connect`;
export const mailboxPath = "/api/beuis/v2";
export const discoveryPath =
  "/api/spdp/v1/discoveryPlus/authorizedAddressesExtended";
export const clients = { app: "edor-app", dashboard: "edor-dashboard" };
export type Folder = "received" | "sent";
export const labels = { received: "INBOX", sent: "SENT" };
export const pageSize = 100;

export type JsonObject = Record<string, unknown>;

export const record = (value: unknown): JsonObject => {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    // SAFETY: JSON objects have string keys, with values narrowed by their consumers.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return value as JsonObject;
  }
  return {};
};

export const string = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

export const number = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

export const boolean = (value: unknown): boolean | null =>
  typeof value === "boolean" ? value : null;

export const identifier = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,255}$/u.test(value);

export const address = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/u.test(value);

const originKeys: PortalOrigin[] = ["dashboard", "app"];

export const portalOrigin = (url: URL): PortalOrigin | undefined => {
  if (url.username || url.password || url.hash) {
    return undefined;
  }
  return originKeys.find((key) => origins[key] === url.origin);
};

export const hasKeys = (value: JsonObject, ...keys: string[]): boolean =>
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

export const json = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
};
