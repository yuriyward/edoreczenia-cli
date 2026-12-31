import { signInOrigins } from "../src/protocol.ts";
import { qrPaths } from "../src/qr-routes.ts";
import { sampleArtifact } from "./qr-pages.ts";

const topicFor = (number: number): string =>
  `11111111-2222-4333-8444-${String(number).padStart(12, "a")}`;
export const tokenFor = (number: number): string =>
  Array.from({ length: 15 }, (_, index) =>
    index === 7 ? topicFor(number) : `sample-qr-secret:${number}=${index}`
  ).join(";");

export interface StatusPlan {
  act?: (issue: number, socket: number) => "confirm" | "drop" | "wait";
  action?: string;
  artifactKey?: string;
  statuses?: string[];
}

const sendStatus = (
  ws: Bun.ServerWebSocket<null>,
  code: number,
  body: string
): void => {
  ws.send(
    `a${JSON.stringify([`MESSAGE\nsubscription:sub-0\ndestination:/topic/${topicFor(code)}\n\n${body}\0`])}`
  );
};

export const fakeQrStatus = (plan: StatusPlan) => {
  const subscriptions: number[] = [];
  let waiting = 0;
  const sockets = new Map<number, Bun.ServerWebSocket<null>>();
  const confirm = (number: number): void => {
    const ws = sockets.get(number);
    if (ws) {
      sendStatus(
        ws,
        number,
        JSON.stringify({
          action:
            plan.action ?? `${signInOrigins.government}${qrPaths.samlArtifact}`,
          [plan.artifactKey ?? "samlart"]: sampleArtifact,
        })
      );
    }
  };

  const socketMessage = (
    ws: Bun.ServerWebSocket<null>,
    message: string,
    issue: number
  ): void => {
    const frames: unknown = JSON.parse(message);
    const frame = Array.isArray(frames) ? String(frames[0]) : "";
    if (
      frame.startsWith("CONNECT\n") &&
      frame.includes("accept-version:1.2,1.1,1.0") &&
      frame.endsWith("\0")
    ) {
      ws.send(
        `a${JSON.stringify(["CONNECTED\nversion:1.2\nheart-beat:10000,10000\n\n\0"])}`
      );
      return;
    }
    const number = Array.from({ length: issue }, (_, index) => index + 1).find(
      (code) => frame.includes(`destination:/topic/${topicFor(code)}\n`)
    );
    if (
      !frame.startsWith("SUBSCRIBE\n") ||
      number === undefined ||
      !frame.endsWith("\0")
    ) {
      ws.close(1002);
      return;
    }
    sockets.set(number, ws);
    subscriptions.push(number);
    const outcome = plan.act?.(number, subscriptions.length) ?? "confirm";
    if (outcome === "drop") {
      ws.close();
      return;
    }
    for (const status of plan.statuses ?? []) {
      sendStatus(ws, number, status);
    }
    if (outcome === "wait") {
      waiting += 1;
    } else {
      confirm(number);
    }
  };

  return {
    confirm,
    disconnect: (number: number) => {
      sockets.get(number)?.close();
    },
    socketMessage,
    subscriptions,
    waiting: () => waiting,
  };
};
