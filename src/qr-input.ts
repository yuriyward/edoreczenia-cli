import { qrError } from "./qr-diagnostics.ts";

export type QrInput = () => ReadableStream<Uint8Array>;

export const qrStdin: QrInput = () => Bun.stdin.stream();

const timeout = () =>
  qrError(
    "CHOICE_TIMEOUT",
    "The wait for an account choice expired.",
    "No line containing a choice id arrived within five minutes.",
    "choice"
  );

// oxlint-disable no-await-in-loop -- An id line can span multiple stdin chunks.
export const readChoiceLine = async (
  input: QrInput,
  ids: ReadonlySet<string>,
  signal: AbortSignal
): Promise<string | null> => {
  if (signal.aborted) {
    throw timeout();
  }
  const reader = input().getReader();
  const stopped = Promise.withResolvers<never>();
  const interrupt = () => {
    stopped.reject(timeout());
  };
  signal.addEventListener("abort", interrupt, { once: true });
  const decoder = new TextDecoder();
  let line = "";
  try {
    for (;;) {
      const part = await Promise.race([reader.read(), stopped.promise]);
      line += decoder.decode(part.value, { stream: !part.done });
      const lines = line.split("\n");
      line = part.done ? "" : (lines.pop() ?? "");
      const answer = lines
        .map((candidate) => candidate.trim())
        .find((id) => ids.has(id));
      if (answer !== undefined || part.done || line.length > 128) {
        return answer ?? null;
      }
    }
  } finally {
    signal.removeEventListener("abort", interrupt);
    try {
      await reader.cancel();
    } finally {
      reader.releaseLock();
    }
  }
};
// oxlint-enable no-await-in-loop
