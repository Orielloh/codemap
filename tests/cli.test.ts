import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { analyzeTypeScript, TypeScriptProject } from "@codemap/typescript-analysis";

const cli = resolve("apps/cli/dist/index.js");

function workspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "codemap-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function run(root: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 15000,
  });
  assert.ifError(result.error);
  return result;
}

test("the built CLI analyzes only selected files without executing the source", (t) => {
  const root = workspace(t);
  const source = "\uFEFFimport './unselected.js';\r\nthrow new Error('private text');";
  writeFileSync(join(root, "entry.ts"), source);
  writeFileSync(join(root, "unselected.ts"), "invalid {");
  const { status, stdout, stderr } = run(root, "example", "entry.ts");
  assert.equal(status, 0, stderr);
  assert.equal(stderr, "");
  assert.doesNotMatch(stdout, /private text/);
  const expected = analyzeTypeScript("example", new Map([["entry.ts", source]]));
  assert.deepEqual(JSON.parse(stdout), expected);
  assert.equal(expected.relationships[0]?.resolution.status, "unresolved");
  assert.equal(expected.relationships[0]?.range.start, 1);
});

test("invalid inputs fail with no snapshot or source disclosure", (t) => {
  const root = workspace(t);
  writeFileSync(join(root, "bad.ts"), "const secret = 'private text");
  writeFileSync(join(root, "binary.ts"), Buffer.from([0xff]));
  for (const [file, message] of [
    ["../entry.ts", /relative/],
    ["missing.ts", /ENOENT/],
    ["bad.ts", /bad.ts:1:/],
    ["binary.ts", /UTF-8/],
  ] as const) {
    const { status, stdout, stderr } = run(root, "example", file);
    assert.equal(status, 1);
    assert.equal(stdout, "");
    assert.match(stderr, message);
    assert.doesNotMatch(stderr, /private text/);
  }
});

test("the CLI refuses a pnpm workspace symlink or Windows junction", () => {
  const link = "node_modules/@codemap/air";
  assert.ok(lstatSync(link).isSymbolicLink(), "Expected the installed workspace link");
  const { status, stdout, stderr } = run(process.cwd(), "example", `${link}/src/index.ts`);
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /symbolic link: node_modules\/@codemap\/air/i);
});

test("project mode indexes configured sources without loading plugins or build artifacts", (t) => {
  const root = workspace(t);
  const config = "tsconfig.app.json";
  const files = new Map([
    [config, '{"compilerOptions":{"plugins":[{"name":"./plugin.cjs"}]}}'],
    ["entry.ts", "import {value} from './value.js'; throw new Error('private');"],
    ["value.ts", "export const value = 1;"],
  ]);
  for (const [path, text] of files) writeFileSync(join(root, path), text);
  writeFileSync(join(root, "plugin.cjs"), "throw new Error('plugin executed')");
  for (const directory of ["node_modules", "dist", ".git"]) {
    mkdirSync(join(root, directory));
    writeFileSync(join(root, directory, "invalid.ts"), "const x = ;");
  }
  const { status, stdout, stderr } = run(root, "--project", "example", config);
  assert.equal(status, 0, stderr);
  assert.deepEqual(JSON.parse(stdout), new TypeScriptProject("example", config).index(files));
  assert.doesNotMatch(stdout, /private|plugin executed/);
  const failed = run(root, "--project", "example", "../tsconfig.json");
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, "");
});

test("diagnostics publishes linked evidence and fails CI only for a required match", (t) => {
  const root = workspace(t);
  writeFileSync(join(root, "tsconfig.json"), "{}");
  writeFileSync(join(root, "entry.ts"), "import './private.js';");
  writeFileSync(join(root, "private.ts"), "export const value=1;");
  for (const level of ["advisory", "required"]) {
    const policy = {
      version: 1,
      boundaries: [{ from: "entry.ts", to: "private.ts", level, reason: "Use the public API." }],
    };
    writeFileSync(join(root, "codemap.json"), JSON.stringify(policy));
    const result = run(root, "--diagnostics", "fixture");
    assert.equal(result.status, level === "required" ? 2 : 0, result.stderr);
    const { index, report } = JSON.parse(result.stdout);
    assert.equal(report.revision, index.revision);
    assert.equal(report.boundaries[0].matches, 1);
    assert.equal(report.findings[0].links[0], index.modules[0].dependencies[0].id);
  }
  writeFileSync(join(root, "codemap.json"), "{");
  const failed = run(root, "--diagnostics", "fixture");
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /codemap\.json/);
});

test("report emits shareable Markdown with Mermaid and standalone vector SVG", (t) => {
  const root = workspace(t);
  writeFileSync(join(root, "tsconfig.json"), "{}");
  writeFileSync(join(root, "util.ts"), "export const sum = (a: number, b: number) => a + b;\n");
  writeFileSync(
    join(root, "app.ts"),
    "import { sum } from './util.js';\nexport const run = () => sum(2, 3);\n",
  );
  const mdRes = run(root, "--report", "demo");
  assert.equal(mdRes.status, 0, mdRes.stderr);
  assert.match(mdRes.stdout, /# Architecture Overview — demo/);
  assert.match(mdRes.stdout, /```mermaid\nflowchart LR/);

  const svgRes = run(root, "--report", "demo", "--svg");
  assert.equal(svgRes.status, 0, svgRes.stderr);
  assert.match(svgRes.stdout, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svgRes.stdout, /demo — Architecture Map/);
});
