import { run } from "../src/cli.ts";

const [dashboard, app, ...args] = process.argv.slice(2);
const configured = process.env.EDOR_TEST_STAGE;
const marker = process.env.EDOR_TEST_MARKER;
process.exitCode = await run(
  args,
  { app, dashboard },
  undefined,
  async (stage, id) => {
    if (stage === configured && marker !== undefined) {
      await Bun.write(marker, id);
      await Bun.sleep(120_000);
    }
  }
);
