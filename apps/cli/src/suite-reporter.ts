import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import type { tap } from "node:test/reporters";
import { installRecorder } from "./runtime-recorder.js";

const limit = Number(process.env["CODEMAP_EVENTS"]);
const records = limit > 0 ? installRecorder(limit) : undefined;

type Observation = { hits: Set<number>; assertions: Set<number>; open: boolean };
const observations: Observation[] = [];
if (process.env["CODEMAP_EVALUATION"] === "1") {
  const active = new AsyncLocalStorage<Observation>();
  function hit(slot: number, value?: unknown) {
    const context = active.getStore();
    if (context?.open) context.hits.add(slot);
    return value;
  }
  Object.defineProperty(globalThis, "__codemapEvaluation", {
    value: {
      hit,
      assertion(offset: number, value: unknown) {
        const context = active.getStore();
        if (context?.open) context.assertions.add(offset);
        return value;
      },
      truthy: (slot: number, value: unknown) => hit(value ? slot : slot + 1, value),
      nullish: (slot: number, value: unknown) => hit(value == null ? slot : slot + 1, value),
      test(slot: number, callback: (context: unknown) => unknown) {
        return function (this: unknown, context: unknown) {
          const scope: Observation = { hits: new Set(), assertions: new Set(), open: true };
          observations[slot] = scope;
          // Close synchronous scopes before a detached microtask can receive credit.
          const close = () => {
            scope.open = false;
          };
          try {
            const result = active.run(scope, () => callback.call(this, context));
            if (result instanceof Promise) return result.finally(close);
            close();
            return result;
          } catch (error) {
            close();
            throw error;
          }
        };
      },
    },
  });
}

// Do not forward test output, assertion payloads or source to the transaction log.
export default async function* report(events: Parameters<typeof tap>[0]) {
  const identity = createHash("sha256");
  const outcomes: string[] = [];
  let passed = 0,
    failed = 0,
    skipped = 0;
  for await (const event of events) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const test = event.data;
    if (test.details.type === "suite") continue;
    // Node emits a synthetic file-level pass when a file registers no tests.
    if (
      test.nesting === 0 &&
      test.line === 1 &&
      test.column === 1 &&
      test.file === resolve(test.name)
    )
      continue;
    identity.update(JSON.stringify([test.nesting, test.name]));
    if (process.env["CODEMAP_EVENTS"] !== undefined)
      outcomes.push(event.type === "test:pass" ? "passed" : "failed");
    if (test.skip || test.todo) skipped++;
    else if (event.type === "test:pass") passed++;
    else failed++;
  }
  yield JSON.stringify({
    passed,
    failed,
    skipped,
    identity: identity.digest("hex"),
    ...(outcomes.length ? { outcomes, records } : {}),
    ...(observations.length
      ? {
          observations: observations.map(({ hits, assertions }) => ({
            hits: [...hits].sort((a, b) => a - b),
            assertions: [...assertions].sort((a, b) => a - b),
          })),
        }
      : {}),
  });
}
