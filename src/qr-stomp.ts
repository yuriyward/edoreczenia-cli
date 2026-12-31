import { record, string } from "./protocol.ts";
import { qrError, qrInvalid } from "./qr-routes.ts";

const heartbeat = 10_000;
const maxFrame = 256 * 1024;

const refused = new Set([
  "REFUSED",
  "REJECTED",
  "CANCELLED",
  "CANCELED",
  "DENIED",
]);

export interface Scan {
  action: string;
  artifact: string;
}

type StatusSocket = WebSocket & Partial<Pick<Bun.WebSocket, "terminate">>;

const confirmed = (body: string): Scan => {
  const { action, samlart, status, error } = record(JSON.parse(body));
  const destination = string(action);
  const artifact = string(samlart);
  if (
    refused.has(String(status).toUpperCase()) ||
    refused.has(String(error).toUpperCase())
  ) {
    throw qrError("SIGN_IN_REFUSED", "The sign-in was refused in mObywatel.");
  }
  if (destination === undefined || artifact === undefined) {
    throw qrInvalid();
  }
  return { action: destination, artifact };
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
  #state: "opening" | "connecting" | "subscribed" = "opening";
  #buffer = "";
  #output?: ReturnType<typeof setInterval>;
  #input?: ReturnType<typeof setTimeout>;
  #idle = heartbeat;

  constructor(
    socket: StatusSocket,
    topic: string,
    done: (scan?: Scan) => void
  ) {
    this.#socket = socket;
    this.#topic = topic;
    this.#done = done;
    this.#activity();
  }

  #activity(): void {
    clearTimeout(this.#input);
    if (this.#idle > 0) {
      this.#input = setTimeout(this.#done, this.#idle);
    }
  }

  #stomp(frame: string): void {
    const split = frame.indexOf("\n\n");
    if (split === -1) {
      throw qrInvalid();
    }
    const header = frame.slice(0, split);
    const [command] = header.split("\n");
    if (command === "CONNECTED" && this.#state === "connecting") {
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
    } else if (command === "MESSAGE" && this.#state === "subscribed") {
      const expected = `destination:/topic/${this.#topic}`;
      const destination = header
        .split("\n")
        .find((line) => line.startsWith("destination:"));
      if (destination !== undefined && destination !== expected) {
        throw qrInvalid();
      }
      this.#done(confirmed(frame.slice(split + 2)));
    } else {
      throw qrInvalid();
    }
  }

  #append(chunk: string): void {
    this.#buffer += chunk;
    if (this.#buffer.length > maxFrame) {
      throw qrInvalid();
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
        throw qrInvalid();
      }
      for (const frame of frames) {
        this.#append(string(frame) ?? "\n");
      }
    } else if (data !== "h") {
      throw qrInvalid();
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
  signal: AbortSignal
): Promise<{ scan?: Scan; upgraded: boolean }> => {
  const done = Promise.withResolvers<Scan | undefined>();
  let upgraded = false;
  const stop = () => {
    done.resolve();
  };
  const stomp = new Stomp(socket, topic, done.resolve);
  socket.addEventListener(
    "open",
    () => {
      upgraded = true;
    },
    { once: true }
  );
  socket.addEventListener("message", (event) => {
    try {
      const data = string(event.data) ?? "";
      stomp.receive(data);
    } catch (error) {
      done.reject(error);
    }
  });
  socket.addEventListener("error", stop);
  socket.addEventListener("close", stop);
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) {
    stop();
  }
  try {
    const scan = await done.promise;
    return { scan, upgraded };
  } finally {
    signal.removeEventListener("abort", stop);
    stomp.close();
  }
};
