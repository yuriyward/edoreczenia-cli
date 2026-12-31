type Receive = (signal: AbortSignal) => Promise<Response>;

const timedBody = (
  body: ReadableStream<Uint8Array>,
  connection: AbortController,
  idleMs: number
) => {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>(
    {
      async cancel() {
        try {
          await reader.cancel();
        } finally {
          reader.releaseLock();
        }
      },
      async pull(controller) {
        const idle = setTimeout(() => {
          connection.abort();
        }, idleMs);
        try {
          const { done, value } = await reader.read();
          if (done) {
            reader.releaseLock();
            controller.close();
          } else {
            controller.enqueue(value);
          }
        } catch (error) {
          reader.releaseLock();
          controller.error(error);
        } finally {
          clearTimeout(idle);
        }
      },
    },
    { highWaterMark: 0 }
  );
};

export const receiveFile = async (
  receive: Receive,
  idleMs: number
): Promise<Response> => {
  const connection = new AbortController();
  const idle = setTimeout(() => {
    connection.abort();
  }, idleMs);
  try {
    const response = await receive(connection.signal);
    if (!response.body) {
      return response;
    }
    return new Response(timedBody(response.body, connection, idleMs), {
      headers: response.headers,
      status: response.status,
      statusText: response.statusText,
    });
  } finally {
    clearTimeout(idle);
  }
};
