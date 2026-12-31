import { record, string } from "./protocol.ts";
import type { JsonObject } from "./protocol.ts";
import type { IgnoredQrStatuses } from "./qr-diagnostics.ts";

const heartbeat = 10_000;
const maxFrame = 256 * 1024;

export interface Scan {
  action: string;
  artifact: string;
}

type StatusSocket = WebSocket & Partial<Pick<Bun.WebSocket, "terminate">>;

const statusMessage = (body: string): JsonObject => {
  try {
    return record(JSON.parse(body));
  } catch {
    return {};
  }
};

const confirmed = (status: JsonObject): Scan | undefined => {
  const action = string(status.action);
  const key = Object.keys(status).find(
    (name) => name.toLowerCase() === "samlart"
  );
  const artifact = key === undefined ? undefined : string(status[key]);
  return action !== undefined && artifact !== undefined
    ? { action, artifact }
    : undefined;
};

const intervals = (headers: string) => {
  const pair = headers
    .split("\n")
    .find((line) => line.startsWith("heart-beat:"));
  const [send, receive] = (pair?.slice("heart-beat:".length) ?? "0,0")
    .split(",")
    .map(Number);
  const bound = (ms: number) =>
    Number.isSafeInteger(ms) && ms > 0 ? Math.max(ms, heartbeat) : 0;
  return { receive: bound(send), send: bound(receive) };
};

const write = (socket: WebSocket, frame: string): void => {
  socket.send(JSON.stringify([frame]));
};

class Stomp {
  readonly #socket: StatusSocket;
  readonly #topic: string;
  readonly #done: (scan?: Scan) => void;
  readonly #subscribed: () => void;
  readonly #ignored: IgnoredQrStatuses;
  #state: "opening" | "connecting" | "subscribed" = "opening";
  #buffer = "";
  #output?: ReturnType<typeof setInterval>;
  #input?: ReturnType<typeof setTimeout>;
  #idle = heartbeat;

  constructor(
    socket: StatusSocket,
    topic: string,
    done: (scan?: Scan) => void,
    subscribed: () => void,
    ignored: IgnoredQrStatuses
  ) {
    this.#socket = socket;
    this.#topic = topic;
    this.#done = done;
    this.#subscribed = subscribed;
    this.#ignored = ignored;
    this.#activity();
  }

  #activity(): void {
    clearTimeout(this.#input);
    if (this.#idle > 0) {
      this.#input = setTimeout(this.#done, this.#idle);
    }
  }

  #connected(header: string): void {
    this.#state = "subscribed";
    const timing = intervals(header);
    this.#idle = timing.receive * 2;
    if (timing.send > 0) {
      this.#output = setInterval(() => {
        if (this.#socket.readyState === WebSocket.OPEN) {
          write(this.#socket, "\n");
        }
      }, timing.send);
    }
    this.#activity();
    write(
      this.#socket,
      `SUBSCRIBE\nid:sub-0\ndestination:/topic/${this.#topic}\n\n\0`
    );
    this.#subscribed();
  }

  #stomp(frame: string): void {
    const split = frame.indexOf("\n\n");
    if (split === -1) {
      return;
    }
    const header = frame.slice(0, split);
    const [command] = header.split("\n");
    if (command === "CONNECTED" && this.#state === "connecting") {
      this.#connected(header);
    } else if (command === "MESSAGE" && this.#state === "subscribed") {
      const expected = `destination:/topic/${this.#topic}`;
      const destination = header
        .split("\n")
        .find((line) => line.startsWith("destination:"));
      const status = statusMessage(frame.slice(split + 2));
      const scan =
        destination === undefined || destination === expected
          ? confirmed(status)
          : undefined;
      if (scan) {
        this.#done(scan);
      } else {
        this.#ignored.add(Object.keys(status));
      }
    }
  }

  #append(chunk: string): void {
    this.#buffer += chunk;
    if (this.#buffer.length > maxFrame) {
      this.#done();
      return;
    }
    let cut = this.#buffer.indexOf("\0");
    while (cut >= 0) {
      const frame = this.#buffer
        .slice(0, cut)
        .replaceAll("\r\n", "\n")
        .trimStart();
      this.#buffer = this.#buffer.slice(cut + 1);
      this.#stomp(frame);
      cut = this.#buffer.indexOf("\0");
    }
    this.#buffer = this.#buffer.trimStart();
  }

  receive(data: string): void {
    this.#activity();
    if (data === "o" && this.#state === "opening") {
      this.#state = "connecting";
      write(
        this.#socket,
        "CONNECT\naccept-version:1.2,1.1,1.0\nheart-beat:10000,10000\n\n\0"
      );
    } else if (data.startsWith("c[")) {
      this.#done();
    } else if (data.startsWith("a[") && data.length <= maxFrame) {
      const frames: unknown = JSON.parse(data.slice(1));
      if (!Array.isArray(frames)) {
        this.#done();
        return;
      }
      for (const frame of frames) {
        this.#append(string(frame) ?? "\n");
      }
    }
  }

  close(): void {
    clearTimeout(this.#input);
    clearInterval(this.#output);
    // The live server can leave a graceful close pending past the sign-in deadline.
    if (this.#socket.terminate) {
      this.#socket.terminate();
    } else {
      this.#socket.close();
    }
  }
}

export const readScan = async (
  socket: WebSocket,
  topic: string,
  signal: AbortSignal,
  subscribed: () => void,
  ignored: IgnoredQrStatuses
): Promise<Scan | undefined> => {
  const done = Promise.withResolvers<Scan | undefined>();
  const stop = () => {
    done.resolve();
  };
  const stomp = new Stomp(socket, topic, done.resolve, subscribed, ignored);
  socket.addEventListener("message", (event) => {
    try {
      stomp.receive(string(event.data) ?? "");
    } catch {
      stop();
    }
  });
  socket.addEventListener("error", stop);
  socket.addEventListener("close", stop);
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) {
    stop();
  }
  try {
    return await done.promise;
  } finally {
    signal.removeEventListener("abort", stop);
    stomp.close();
  }
};
