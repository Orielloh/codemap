import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createSnapshot, type DependencyDeclaration } from "@codemap/air";

const context = { repository: "test", revision: "fixture-1", analyzer: "fixture" };
const selfImport: DependencyDeclaration = {
  kind: "import",
  typeOnly: false,
  specifier: "./a.js",
  range: { start: 0, end: 16 },
  resolution: { status: "resolved", target: "a.ts" },
};

test("a resolved relationship requires a target module in the same snapshot", () => {
  const module = { path: "b.ts", length: 20, declarations: [selfImport] };
  assert.throws(() => createSnapshot(context, [module]), /target/);
});

test("module and declaration identities must be unique within the revision", () => {
  const module = { path: "a.ts", length: 20, declarations: [selfImport] };
  assert.throws(() => createSnapshot(context, [module, module]), /Duplicate module/);
  assert.throws(
    () => createSnapshot(context, [{ ...module, declarations: [selfImport, selfImport] }]),
    /Duplicate relationship/,
  );
});

test("evidence cannot point beyond a source or use an empty or fractional range", () => {
  for (const [start, end] of [
    [-1, 1],
    [0, 21],
    [1, 1],
    [1.5, 10],
  ] as const) {
    const declaration = { ...selfImport, range: { start, end } };
    assert.throws(
      () => createSnapshot(context, [{ path: "a.ts", length: 20, declarations: [declaration] }]),
      /range/,
    );
  }
});
