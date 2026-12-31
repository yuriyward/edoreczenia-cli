import { expect } from "bun:test";

import { record } from "../src/protocol.ts";
import type { Result } from "./harness.ts";

export const data = (result: Result) => {
  expect(result.code).toBe(0);
  return record(record(JSON.parse(result.stdout)).data);
};

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Parse the public JSON command result.
export const items = (value: unknown) =>
  Array.isArray(value) ? value.map(record) : [];

export const fileCalls = (calls: { path: string }[]) =>
  calls.filter(
    ({ path: requestPath }) =>
      requestPath.includes("/attachments/") ||
      requestPath.includes("/evidences/purde/")
  );
