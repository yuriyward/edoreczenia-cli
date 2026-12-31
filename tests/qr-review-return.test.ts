import { expect, test } from "bun:test";

import { origins, realmPath, signInOrigins } from "../src/protocol.ts";
import { qrPaths } from "../src/qr-routes.ts";
import { waitFor } from "./harness.ts";
import { controlClock } from "./qr-clock.ts";
import { qrHarness } from "./qr-harness.ts";
import {
  endpoint,
  epuap,
  form,
  hidden,
  html,
  sampleArtifact,
  target,
} from "./qr-pages.ts";

test("a scan near the wait deadline gets time for the artifact and session", async () => {
  const pending = Promise.withResolvers<undefined>();
  const fake = await qrHarness({ artifactHold: pending.promise });
  try {
    const run = fake.qr(["--wait", "0.1"], ({ event }) => {
      if (event === "code_ready") {
        fake.advance(5999);
      }
    });
    try {
      await waitFor(() =>
        fake.calls.some(({ path }) => path === qrPaths.samlArtifact)
      );
      fake.advance(20_000);
      pending.resolve();
      const result = await run;
      expect(result.code).toBe(0);
    } finally {
      pending.resolve();
      await run;
    }
  } finally {
    await fake.clean();
  }
});

test("ends a single return request after its 30-second budget", async () => {
  const pending = Promise.withResolvers<undefined>();
  const fake = await qrHarness({ artifactHold: pending.promise });
  try {
    const run = fake.qr();
    try {
      await waitFor(() =>
        fake.calls.some(({ path }) => path === qrPaths.samlArtifact)
      );
      fake.advance(30_001);
      pending.resolve();
      const result = await run;
      expect(result.code).toBe(1);
      expect(result.events.at(-1)).toMatchObject({
        code: "PORTAL_UNAVAILABLE",
        step: "return",
      });
      expect(String(result.events.at(-1)?.reason)).toContain("30");
    } finally {
      pending.resolve();
      await run;
    }
  } finally {
    await fake.clean();
  }
});

test("follows a relative action and the three post-scan path prefixes", async () => {
  const login = target(
    "/login/sample-consumer?lang=pl",
    signInOrigins.government
  );
  const acs = target(
    "/mlpz/sample-acs?ORIGIN=eDOR_IAM&SAMLart=sample",
    signInOrigins.epuap
  );
  const broker = target(
    `${realmPath}/broker/sample/endpoint?SigAlg=sample`,
    origins.dashboard
  );
  const next = target(
    `${realmPath}/login-actions/sample?state=sample`,
    origins.dashboard
  );
  let returned = false;
  const fake = await qrHarness({
    action: login.pathname + login.search,
    async onRequest(request, url) {
      switch (url.pathname) {
        case login.pathname: {
          expect(url.search).toBe(login.search);
          expect(await request.text()).toBe(`SAMLart=${sampleArtifact}`);
          return Response.redirect(acs, 303);
        }
        case acs.pathname: {
          expect(url.search).toBe(acs.search);
          return form(
            broker,
            hidden("lang", "pl") + hidden("code", "sample-return-value")
          );
        }
        case broker.pathname: {
          expect(request.method).toBe("POST");
          expect(url.search).toBe(broker.search);
          return Response.redirect(next, 303);
        }
        case next.pathname: {
          returned = true;
          return Response.redirect(endpoint, 303);
        }
        default: {
          return null;
        }
      }
    },
  });
  try {
    const result = await fake.qr();
    expect(result.code).toBe(0);
    expect(returned).toBe(true);
  } finally {
    await fake.clean();
  }
});

test("picks the only allowed automatic form and tolerates a submit button", async () => {
  const fake = await qrHarness({
    async onRequest(request, url) {
      if (request.method === "POST" && url.pathname === qrPaths.samlRequest) {
        expect(new URLSearchParams(await request.text()).get("code")).toBe(
          "sample-hidden-code"
        );
      }
      if (request.method === "GET" && url.pathname === epuap.pathname) {
        return html(`<form method="post" action="${signInOrigins.government}${qrPaths.samlRequest}">
          ${hidden("SAMLRequest", "sample-request")}${hidden("code", "sample-hidden-code")}<button>Continue</button></form>
          <form method="post" action="https://example.invalid/elsewhere"><input type="hidden" name="sample-field"></form>
          <form method="post" action="${signInOrigins.government}${qrPaths.samlRequest}"><textarea name="sample-message"></textarea></form>`);
      }
      return null;
    },
  });
  try {
    const result = await fake.qr();
    expect(result.code).toBe(0);
    expect(
      fake.calls.filter(({ path }) => path === qrPaths.samlRequest)
    ).toHaveLength(1);
  } finally {
    await fake.clean();
  }
});

test("reports the refused target after confirmation without exposing its identifiers", async () => {
  const fake = await qrHarness({
    action: `https://${new URL(signInOrigins.government).hostname}/outside/${sampleArtifact}?relay=${sampleArtifact}`,
  });
  try {
    const result = await fake.qr();
    expect(result.events.map(({ event }) => event)).toEqual([
      "code_ready",
      "confirmed",
      "failed",
    ]);
    expect(result.events.at(-1)).toMatchObject({
      code: "REQUEST_NOT_ALLOWED",
      next: "bun run src/cli.ts auth login --qr <file.png>",
      step: "confirmation",
    });
    expect(String(result.events.at(-1)?.reason)).toContain("login.gov.pl");
    expect(result.stderr).toContain("refused");
    expect(result.stderr).not.toContain(sampleArtifact);
    expect(JSON.stringify(result.events.at(-1))).not.toContain(sampleArtifact);
  } finally {
    await fake.clean();
  }
});

test("gives a QR recovery command after portal session assembly fails", async () => {
  const fake = await qrHarness();
  try {
    fake.setup.personal = 0;
    const result = await fake.qr();
    expect(result.events.at(-1)).toMatchObject({
      code: "PERSONAL_MAILBOX_REQUIRED",
      next: "bun run src/cli.ts auth login --qr <file.png>",
      step: "session",
    });
  } finally {
    await fake.clean();
  }
});

test("reports names and control kinds for an interactive return form", async () => {
  const fake = await qrHarness({
    onRequest(request, url) {
      if (request.method === "POST" && url.pathname === epuap.pathname) {
        return form(
          endpoint,
          `${hidden(
            "state",
            sampleArtifact
          )}<input type="email" name="contact" value="sample-private-address"><input type="number" name="amount"><textarea name="note">sample-private-text</textarea>`
        );
      }
      return null;
    },
  });
  try {
    const result = await fake.qr();
    expect(result.code).toBe(1);
    expect(fake.calls.some(({ path }) => path === qrPaths.callback)).toBe(
      false
    );
    const reason = String(result.events.at(-1)?.reason);
    for (const word of [
      "200",
      "serwis.epuap.gov.pl",
      "contact",
      "email",
      "number",
      "textarea",
    ]) {
      expect(reason).toContain(word);
    }
    expect(reason).not.toContain("sample-private");
    expect(reason).not.toContain(sampleArtifact);
  } finally {
    await fake.clean();
  }
});

test("the return chain has two minutes in total across shorter requests", async () => {
  const control = controlClock();
  const fake = await qrHarness(
    {
      onRequest(_request, url) {
        if (url.pathname === qrPaths.samlArtifact) {
          control.advance(29_000);
          return Response.redirect(target("/mlpz/step-1", signInOrigins.epuap));
        }
        if (!url.pathname.startsWith("/mlpz/step-")) {
          return null;
        }
        control.advance(29_000);
        const step = Number(url.pathname.slice("/mlpz/step-".length));
        return Response.redirect(
          target(`/mlpz/step-${step + 1}`, signInOrigins.epuap)
        );
      },
    },
    control
  );
  try {
    const result = await fake.qr();
    expect(result.code).toBe(1);
    expect(result.events.at(-1)).toMatchObject({
      code: "SIGN_IN_TIMEOUT",
      step: "return",
    });
    expect(String(result.events.at(-1)?.reason)).toContain("Two-minute");
    expect(fake.calls.some(({ path }) => path === "/mlpz/step-5")).toBe(false);
  } finally {
    await fake.clean();
  }
});
