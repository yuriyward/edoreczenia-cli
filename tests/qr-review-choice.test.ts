import { expect, test } from "bun:test";
import { createHash } from "node:crypto";

import { qrPaths } from "../src/qr-routes.ts";
import { waitFor } from "./harness.ts";
import { qrHarness } from "./qr-harness.ts";
import { endpoint, epuap, form, hidden, html } from "./qr-pages.ts";

const privateLabel = "Example person 18001234567";
const choicePage = `
  <input type="text" name="unrelated">
  <form method="post" action="${epuap}"><input type="password" name="sample-password"></form>
  <form method="post" action="${epuap}">
    <label><input type="radio" name="context" value="sample-person">${privateLabel}</label>
    <label><input type="radio" name="context" value="sample-company">Example company</label>
    <input type="checkbox" name="remember" checked>
    <button type="button">Anuluj</button>
    <button name="accept" value="sample-first">Continue</button>
    <button name="accept" value="sample-second">Other continue</button>
  </form>`;

const personId = createHash("sha256")
  .update(privateLabel.toLowerCase())
  .digest("hex")
  .slice(0, 24);

const choices = async (submitted: URLSearchParams[] = []) =>
  await qrHarness({
    async onRequest(request, url) {
      if (request.method !== "POST" || url.pathname !== epuap.pathname) {
        return null;
      }
      const fields = new URLSearchParams(await request.text());
      if (!fields.has("context")) {
        return html(choicePage);
      }
      submitted.push(fields);
      return form(endpoint, hidden("SAMLResponse", "sample-person-response"));
    },
  });

test("reads a masked ambiguous choice from stdin in the same scan", async () => {
  const submitted: URLSearchParams[] = [];
  const fake = await choices(submitted);
  try {
    const { output } = fake.spawn(
      ["auth", "login", "--qr", fake.png, "--choose", "-"],
      `${personId}\n`
    );
    const result = await output;
    expect(result.code).toBe(0);
    expect(result.events.map(({ event }) => event)).toEqual([
      "code_ready",
      "confirmed",
      "choice_needed",
      "signed_in",
    ]);
    expect(result.stdout).toContain(personId);
    expect(result.stdout).not.toContain("18001234567");
    expect(submitted.map((fields) => fields.toString())).toEqual([
      "context=sample-person&accept=sample-first",
    ]);
    expect(
      fake.calls.filter(({ path }) => path === qrPaths.picture)
    ).toHaveLength(1);
  } finally {
    await fake.clean();
  }
});

test.each([false, true])(
  "stdin choice has its own five-minute deadline (timeout %s)",
  async (expires) => {
    const fake = await choices();
    const stream =
      Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    let reading = false;
    const input = () => {
      reading = true;
      return new ReadableStream<Uint8Array>({ start: stream.resolve });
    };
    try {
      const run = fake.qr(["--choose", "-"], undefined, input);
      try {
        await waitFor(() => reading);
        fake.advance(expires ? 5 * 60_000 : 4 * 60_000);
        if (!expires) {
          const writer = await stream.promise;
          writer.enqueue(
            new TextEncoder().encode(`sample-unknown-id\n${personId}\n`)
          );
        }
        const result = await run;
        expect(result.code).toBe(expires ? 1 : 0);
        if (expires) {
          expect(result.events.at(-1)).toMatchObject({
            code: "CHOICE_TIMEOUT",
            step: "choice",
          });
        }
        expect(fake.subscriptions).toEqual([1]);
      } finally {
        fake.advance(6 * 60_000);
        await run;
      }
    } finally {
      await fake.clean();
    }
  }
);
