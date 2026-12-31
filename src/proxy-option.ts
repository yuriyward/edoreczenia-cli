import { command, usage } from "./errors.ts";

export const proxyUrl = (value: string): URL => {
  const proxy = URL.parse(value);
  if (
    !proxy ||
    !["http:", "https:"].includes(proxy.protocol) ||
    proxy.pathname !== "/" ||
    proxy.search ||
    proxy.hash
  ) {
    throw usage(
      "Supply an HTTP or HTTPS proxy URL.",
      `${command} --proxy <url> letters list --live`
    );
  }
  return proxy;
};

export const configuredProxy = (flag: URL | undefined): URL | undefined => {
  if (flag) {
    return flag;
  }
  const value = process.env.EDORECZENIA_PROXY;
  return value === undefined || value === "" ? undefined : proxyUrl(value);
};
