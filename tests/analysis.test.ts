import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  AnalysisInputError,
  analyzeTypeScript,
  maxSourceBytes,
  validateSelection,
} from "@codemap/typescript-analysis";

const entry = [
  "// 📍 import './invented.js';",
  "import type { Item } from './item.js';",
  "import { run } from './item.js';",
  "export { run } from './item.js';",
  "const text = \"import './fake.js'\";",
  "void import('./late.js');",
].join("\r\n");
const files = new Map([
  ["src/index.ts", entry],
  ["src/item.ts", "import './index.js'; export interface Item {} export function run() {}"],
  ["src/isolated.ts", ""],
]);

test("static declarations retain direction, multiplicity, cycles and exact UTF-16 ranges", () => {
  const snapshot = analyzeTypeScript("sample", files);
  assert.equal(snapshot.schemaVersion, 1);
  assert.equal(snapshot.repository, "sample");
  assert.match(snapshot.revision, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(
    snapshot.modules.map((m) => m.path),
    ["src/index.ts", "src/isolated.ts", "src/item.ts"],
  );
  assert.deepEqual(
    snapshot.relationships.map((r) => [r.source, r.kind, r.typeOnly, r.resolution]),
    [
      ["src/index.ts", "import", true, { status: "resolved", target: "src/item.ts" }],
      ["src/index.ts", "import", false, { status: "resolved", target: "src/item.ts" }],
      ["src/index.ts", "re-export", false, { status: "resolved", target: "src/item.ts" }],
      ["src/item.ts", "import", false, { status: "resolved", target: "src/index.ts" }],
    ],
  );
  assert.equal(new Set(snapshot.relationships.map((r) => r.id)).size, 4);
  assert.deepEqual(
    snapshot.relationships.map(({ source, range }) =>
      files.get(source)?.slice(range.start, range.end),
    ),
    [
      "import type { Item } from './item.js';",
      "import { run } from './item.js';",
      "export { run } from './item.js';",
      "import './index.js';",
    ],
  );
});

test("reordering changes nothing and an edit changes the content revision", () => {
  const snapshot = analyzeTypeScript("sample", files);
  const reordered = new Map([...files].reverse());
  assert.deepEqual(analyzeTypeScript("sample", reordered), snapshot);
  reordered.set("src/isolated.ts", "// edit");
  assert.notEqual(analyzeTypeScript("sample", reordered).revision, snapshot.revision);
});

test("resolution is confined to the selection and never invents external modules", () => {
  const snapshot = analyzeTypeScript(
    "sample",
    new Map([
      [
        "index.ts",
        "import 'typescript'; import './absent.js'; import '../index.js'; import './index';",
      ],
    ]),
  );
  assert.deepEqual(
    snapshot.relationships.map((r) => [r.specifier, r.resolution]),
    [
      ["typescript", { status: "unresolved", reason: "unsupported-specifier" }],
      ["./absent.js", { status: "unresolved", reason: "not-in-selection" }],
      ["../index.js", { status: "unresolved", reason: "outside-root" }],
      ["./index", { status: "unresolved", reason: "unsupported-specifier" }],
    ],
  );
  assert.equal(snapshot.modules.length, 1);
});

test("syntactic errors prevent publication of recovered parser output", () => {
  assert.throws(
    () => analyzeTypeScript("sample", new Map([["bad.ts", "import {;"]])),
    (error) => error instanceof AnalysisInputError && /bad.ts:1:\d+.*TS\d+/.test(error.message),
  );
});

test("explicit TS paths must match exactly, while emitted JS paths allow extension substitution", () => {
  const snapshot = analyzeTypeScript(
    "sample",
    new Map([
      ["index.tsx", "import './a.tsx'; import './a.d.ts'; import './a.ts'; import './view.jsx';"],
      ["a.ts", ""],
      ["view.tsx", "export const view = <main />;"],
    ]),
  );
  assert.deepEqual(
    snapshot.relationships.map((r) => r.resolution),
    [
      { status: "unresolved", reason: "not-in-selection" },
      { status: "unresolved", reason: "unsupported-specifier" },
      { status: "resolved", target: "a.ts" },
      { status: "resolved", target: "view.tsx" },
    ],
  );
});

test("file selection rejects ambiguity, unsafe paths, invalid identifiers and oversized requests", () => {
  for (const path of [
    "/x.ts",
    "C:/x.ts",
    "a\\b.ts",
    "a/../b.ts",
    "a//b.ts",
    "a.ts:stream.ts",
    "NUL.ts",
    "x.d.ts",
    "x.js",
  ]) {
    assert.throws(() => validateSelection("sample", [path]), AnalysisInputError);
  }
  assert.throws(() => validateSelection("../sample", ["a.ts"]), AnalysisInputError);
  assert.throws(() => validateSelection("sample", ["a.ts", "A.ts"]), AnalysisInputError);
  assert.throws(() => validateSelection("sample", []), AnalysisInputError);
  assert.throws(
    () =>
      validateSelection(
        "sample",
        Array.from({ length: 257 }, (_, i) => `${i}.ts`),
      ),
    AnalysisInputError,
  );
  const files = new Map([
    ["a.ts", "é".repeat(maxSourceBytes / 2)],
    ["b.ts", "x"],
  ]);
  assert.throws(() => analyzeTypeScript("sample", files), /4 MiB/);
});
