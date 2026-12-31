import { expect, test } from "bun:test";

import { cookieHeader, updateCookies } from "../src/cookies.ts";
import type { Cookie } from "../src/cookies.ts";
import { signInOrigins } from "../src/protocol.ts";

test("QR cookies respect each government parent domain and the cookie path", () => {
  const jar: Cookie[] = [];
  const domains = {
    epuap: "epuap.gov.pl",
    government: "login.gov.pl",
    mobile: "mobywatel.gov.pl",
  };
  for (const key of ["epuap", "government", "mobile"] as const) {
    const url = new URL("/sample/issue", signInOrigins[key]);
    updateCookies(
      jar,
      url,
      [
        `sample=${key}; Domain=.${domains[key]}; Path=/sample`,
        "bad=sample; Domain=.gov.pl; Path=/",
      ],
      true
    );
  }
  for (const key of ["epuap", "government", "mobile"] as const) {
    expect(
      cookieHeader(jar, new URL("/sample/return", signInOrigins[key]))
    ).toBe(`sample=${key}`);
    expect(cookieHeader(jar, new URL("/", signInOrigins[key]))).toBe("");
  }
});
