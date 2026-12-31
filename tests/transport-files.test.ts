import { expect, test } from "bun:test";

import { Portal } from "../src/transport.ts";
import { fakePortal, scenario } from "./fake-portal.ts";
import { sample } from "./sample.ts";

const responseWithGaps = (gaps: number[]): Response => {
  let index = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        const gap = gaps[index];
        if (gap === undefined) {
          controller.close();
          return;
        }
        index += 1;
        await Bun.sleep(gap);
        controller.enqueue(new Uint8Array([65]));
      },
    }),
    { headers: { "Content-Type": "application/octet-stream" } }
  );
};

test("a real transport file stream survives progress and aborts on silence", async () => {
  let gaps = [0, 40, 40, 40, 40, 40];
  const fake = fakePortal({
    ...scenario(),
    mailbox: { attachment: () => responseWithGaps(gaps) },
  });
  try {
    const portal = new Portal(fake.bases, undefined, undefined, {
      fileIdleMs: 125,
    });
    const client = portal.mailbox(
      { address: sample.mailbox, organizationId: "sample-org" },
      sample.access
    );
    const readable = await client.readable(sample.opened);
    await client.get(readable);
    const progressing = await client.attachment(readable, sample.attachment);
    expect(await progressing.text()).toBe("AAAAAA");

    gaps = [0, 625];
    const stalled = await client.attachment(readable, sample.attachment);
    const outcome = await Promise.race([
      stalled.text().then(
        () => "finished",
        () => "aborted"
      ),
      Bun.sleep(450).then(() => "still waiting"),
    ]);
    expect(outcome).toBe("aborted");
  } finally {
    await fake.server.stop(true);
  }
});
