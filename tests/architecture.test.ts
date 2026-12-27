import { strict as assert } from "node:assert";
import { globSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import ts from "typescript";

// Dependency order is significant. A workspace can depend only on earlier entries.
const policy = [
  { root: "packages/air", name: "@codemap/air", dependencies: {}, builtins: [] },
  {
    root: "packages/typescript-analysis",
    name: "@codemap/typescript-analysis",
    dependencies: { "@codemap/air": "workspace:*", typescript: "catalog:" },
    builtins: ["node:crypto", "node:path"],
  },
  {
    root: "apps/cli",
    name: "@codemap/cli",
    dependencies: { "@codemap/typescript-analysis": "workspace:*" },
    builtins: [
      "node:fs",
      "node:buffer",
      "node:http",
      "node:crypto",
      "node:path",
      "node:child_process",
      "node:url",
      "node:os",
      "node:test/reporters",
      "node:async_hooks",
    ],
  },
  {
    root: "apps/canvas",
    name: "@codemap/canvas",
    dependencies: { "@codemap/air": "workspace:*" },
    builtins: [],
  },
];

test("every workspace has an explicit, acyclic dependency policy and a single public entry", () => {
  const manifests = globSync(["apps/*/package.json", "packages/*/package.json"]);
  assert.deepEqual(manifests.sort(), policy.map((p) => join(p.root, "package.json")).sort());
  const approved = new Set<string>();
  for (const { root, name, dependencies } of policy) {
    const manifest: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    assert.ok(manifest && typeof manifest === "object" && "name" in manifest);
    assert.equal(manifest.name, name);
    assert.deepEqual("dependencies" in manifest ? manifest.dependencies : {}, dependencies, name);
    assert.ok(!("optionalDependencies" in manifest || "peerDependencies" in manifest), name);
    if (root.startsWith("packages/")) {
      assert.ok("exports" in manifest);
      assert.deepEqual(manifest.exports, {
        ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
      });
    }
    for (const dependency of Object.keys(dependencies)) {
      if (dependency.startsWith("@codemap/")) {
        assert.ok(approved.has(dependency), `${name} cannot depend on ${dependency}`);
      }
    }
    approved.add(name);
  }
});

function checkImports(root: string, file: string, text: string, allowed: Set<string>) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  assert.equal(
    source.referencedFiles.length +
      source.typeReferenceDirectives.length +
      source.libReferenceDirectives.length,
    0,
    `Unexpected reference directive in ${file}`,
  );

  function check(specifier: ts.Node | undefined) {
    assert.ok(specifier && ts.isStringLiteralLike(specifier), `Computed import in ${file}`);
    const request = specifier.text;
    if (allowed.has(request)) return;
    const path = relative(root, resolve(dirname(file), request));
    assert.ok(
      /^\.{1,2}\//.test(request) &&
        !request.includes("\\") &&
        !path.startsWith(`..${sep}`) &&
        path !== ".." &&
        path.endsWith(".js"),
      `Forbidden import in ${file}: ${request}`,
    );
  }

  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) check(node.moduleSpecifier);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      check(node.argument.literal);
    } else if (ts.isExternalModuleReference(node)) {
      check(node.expression);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      check(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

for (const { root, name, dependencies, builtins } of policy) {
  test(`${name} uses only its own sources and approved public imports`, () => {
    const allowed = new Set([...Object.keys(dependencies), ...builtins]);
    const files = globSync(`${root}/src/**/*.{ts,tsx,mts,cts}`);
    assert.ok(files.includes(join(root, "src/index.ts")));
    for (const file of files) {
      checkImports(join(root, "src"), file, readFileSync(file, "utf8"), allowed);
    }
  });
}

test("the boundary check rejects private paths, undeclared imports and dynamic bypasses", () => {
  for (const text of [
    "export * from '../../air/src/index.js'",
    "import type { T } from '@codemap/air/src/internal'",
    "type T = import('node:fs').Stats",
    "void import('unapproved')",
    "void import(name)",
    "require('node:http')",
    "/// <reference path='../private.ts' />",
  ]) {
    assert.throws(
      () => checkImports("src", "src/index.ts", text, new Set(["@codemap/air"])),
      assert.AssertionError,
    );
  }
});
