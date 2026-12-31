import { origins, record, signInOrigins } from "../src/protocol.ts";
import { qrPaths } from "../src/qr-routes.ts";
import { fakeAuth } from "./fake-auth.ts";
import { scenario } from "./fake-portal.ts";
import {
  choiceForm,
  endpoint,
  epuap,
  form,
  hidden,
  html,
  problem,
  target,
  mobileCookie,
  sampleArtifact,
} from "./qr-pages.ts";
import type { ChoicePage } from "./qr-pages.ts";
import { fakeQrStatus, tokenFor } from "./qr-socket.ts";
import type { StatusPlan } from "./qr-socket.ts";
import { sample } from "./sample.ts";

export { tokenFor } from "./qr-socket.ts";
export { mobileCookie, privatePage, sampleArtifact } from "./qr-pages.ts";
export const pictureData =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAYoz4wAAAABJRU5ErkJggg==";

interface Plan extends StatusPlan {
  upgradeDenied?: boolean;
  onRequest?: (
    request: Request,
    url: URL
  ) => Response | null | undefined | Promise<Response | null | undefined>;
  artifactHold?: Promise<undefined>;
  choice?: ChoicePage;
  portalError?: boolean;
  formAtStart?: "text" | "password";
}

const fakeSignedIn = async (
  auth: ReturnType<typeof fakeAuth>,
  url: URL
): Promise<Response> => {
  const request = new Request(url, {
    headers: { Cookie: `KEYCLOAK_IDENTITY=${sample.cookie}` },
  });
  const result = await auth(request, url);
  const headers = new Headers(result?.headers);
  headers.set(
    "Set-Cookie",
    `KEYCLOAK_IDENTITY=${sample.cookie}; Domain=edoreczenia.gov.pl; Path=/auth/realms/EDOR/`
  );
  return new Response(null, { headers, status: result?.status ?? 500 });
};

export const fakeQr = (plan: Plan = {}) => {
  const setup = scenario();
  const auth = fakeAuth(setup);
  const calls: {
    method: string;
    path: string;
    cookie: string;
    origin: string | null;
  }[] = [];
  const choices: string[] = [];
  let authorize: URL | undefined;
  let issue = 0;
  const status = fakeQrStatus(plan);

  const epuapResponse = async (request: Request): Promise<Response> => {
    if (request.method === "GET") {
      const field = plan.formAtStart;
      const fields =
        hidden("SAMLRequest", "sample-epuap-request") +
        (field ? `<input type="${field}" name="sample-visible">` : "");
      return form(
        target(qrPaths.samlRequest, signInOrigins.government),
        fields
      );
    }
    const fields = new URLSearchParams(await request.text());
    if (fields.has("context")) {
      choices.push(fields.get("context") ?? "");
    } else if (plan.choice) {
      return choiceForm(plan.choice, issue);
    }
    return form(endpoint, hidden("SAMLResponse", "sample-epuap-response"));
  };

  const qrHop = async (
    request: Request,
    url: URL
  ): Promise<Response | undefined> => {
    switch (url.pathname) {
      case qrPaths.authorize: {
        if (url.searchParams.get("kc_idp_hint") !== "mlpz") {
          return undefined;
        }
        authorize = new URL(url.pathname + url.search, origins.dashboard);
        return Response.redirect(
          target(qrPaths.broker, origins.dashboard),
          303
        );
      }
      case qrPaths.broker: {
        return Response.redirect(
          target("/mlpz/login", signInOrigins.epuap),
          303
        );
      }
      case "/mlpz/login": {
        return Response.redirect(epuap);
      }
      case qrPaths.context: {
        return await epuapResponse(request);
      }
      case qrPaths.samlRequest: {
        return Response.redirect(
          target(qrPaths.governmentLogin, signInOrigins.government),
          301
        );
      }
      case qrPaths.governmentLogin: {
        return html("Sample sign-in");
      }
      case qrPaths.entries: {
        return Response.json({
          mainEntries: [
            { identityProviderId: "sample-mobile-id", type: "MOBILE_ID" },
          ],
        });
      }
      case `${qrPaths.provider}sample-mobile-id/authenticate`: {
        return form(
          target(qrPaths.mobileLogin, signInOrigins.mobile),
          hidden("postLocationUrl", "sample-post-url") +
            hidden("redirectLocationUrl", "sample-redirect-url") +
            hidden("SAMLRequest", "sample-mobile-request")
        );
      }
      case qrPaths.mobileLogin: {
        return new Response(null, {
          headers: {
            Location: "/",
            "Set-Cookie": `MOBILE=${mobileCookie}; Path=/`,
          },
          status: 302,
        });
      }
      case "/": {
        return html("Sample mObywatel");
      }
      case qrPaths.picture: {
        issue += 1;
        return Response.json({ token: tokenFor(issue), value: pictureData });
      }
      case qrPaths.info: {
        return Response.json({ websocket: true });
      }
      case qrPaths.samlArtifact: {
        const fields = new URLSearchParams(await request.text());
        await plan.artifactHold;
        if (
          fields.size !== 1 ||
          fields.get("SAMLart") !== sampleArtifact ||
          plan.portalError === true
        ) {
          return problem();
        }
        return form(
          epuap,
          hidden("SAMLResponse", "sample-government-response")
        );
      }
      case qrPaths.callback: {
        return authorize ? await fakeSignedIn(auth, authorize) : problem();
      }
      default: {
        return undefined;
      }
    }
  };

  const server = Bun.serve<null>({
    async fetch(request, http): Promise<Response | undefined> {
      const url = new URL(request.url);
      const cookie = request.headers.get("cookie") ?? "";
      const origin = request.headers.get("origin");
      calls.push({
        cookie,
        method: request.method,
        origin,
        path: url.pathname,
      });
      if (
        /^\/statuswebsocket\/\d{3}\/[A-Za-z0-9_-]{8}\/websocket$/u.test(
          url.pathname
        )
      ) {
        if (
          plan.upgradeDenied !== true &&
          request.method === "GET" &&
          origin === signInOrigins.mobile &&
          cookie === `MOBILE=${mobileCookie}` &&
          http.upgrade(request, { data: null })
        ) {
          // oxlint-disable-next-line unicorn/no-useless-undefined -- Bun expects no HTTP response after an upgrade.
          return undefined;
        }
        return new Response(null, { status: 400 });
      }
      return (
        (await plan.onRequest?.(request, url)) ??
        (await qrHop(request, url)) ??
        (await auth(request, url)) ??
        new Response(null, { status: 404 })
      );
    },
    hostname: "127.0.0.1",
    port: 0,
    websocket: {
      message(ws, message) {
        status.socketMessage(ws, message.toString(), issue);
      },
      open(ws) {
        ws.send("o");
      },
    },
  });
  const base = server.url.origin;
  const bases = {
    app: base,
    dashboard: base,
    epuap: base,
    government: base,
    mobile: base,
  };
  return {
    bases,
    calls,
    choices,
    confirm: status.confirm,
    disconnect: status.disconnect,
    server,
    setup,
    subscriptions: status.subscriptions,
    waiting: status.waiting,
  };
};

export const qrOutput = (stdout: string) =>
  stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => record(JSON.parse(line)));
