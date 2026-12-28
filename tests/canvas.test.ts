import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { TypeScriptProject } from "@codemap/typescript-analysis";

test("canvas publishes complete revisions and serves only their indexed source", {
  timeout: 20000,
}, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "codemap-canvas-"));
  const files = new Map([
    ["tsconfig.json", '{"files":["entry.ts"]}'],
    ["entry.ts", "export const greeting = () => 'private text';"],
    ["hidden.ts", "export const unrelated = true;"],
  ]);
  for (const [path, text] of files) writeFileSync(join(root, path), text);
  const child = spawn(process.execPath, [resolve("apps/cli/dist/canvas.js"), "example"], {
    cwd: root,
    env: { ...process.env, CODEMAP_PORT: "0" },
    timeout: 15000,
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const terminated = once(child, "exit");
      child.kill();
      await terminated;
    }
    rmSync(root, { recursive: true, force: true });
  });
  const [message] = await once(child.stdout, "data", { signal: AbortSignal.timeout(8000) });
  const url = String(message).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
  assert.ok(url);
  const get = (path: string) =>
    fetch(url + path, {
      headers: { "Sec-Fetch-Site": "same-origin", "X-CodeMap": "canvas" },
      signal: t.signal,
    });
  assert.equal((await fetch(url + "index")).status, 403);
  assert.equal((await get("package.json")).status, 404);
  assert.equal((await get("dist/index.js")).status, 200);
  const home = await get("");
  assert.match(await home.text(), /type="importmap".+\/air\/index.js/);
  assert.match(home.headers.get("content-security-policy") ?? "", /script-src 'self' 'sha256-/);
  assert.equal((await get("air/index.js")).status, 200);
  assert.equal((await get("air/proposal.js")).status, 200);
  assert.equal((await get("air/proposal.ts")).status, 404);
  const expected = new TypeScriptProject("example").index(files);
  const snapshot = await (await get("index")).text();
  assert.doesNotMatch(snapshot, /private text/);
  assert.deepEqual(JSON.parse(snapshot), expected);
  const module = expected.modules[0];
  assert.ok(module);
  const revision = encodeURIComponent(expected.revision);
  const diagnostics = `diagnostics?revision=${revision}`;
  assert.equal((await fetch(url + diagnostics)).status, 403);
  const report = await get(diagnostics);
  assert.equal(report.status, 200);
  assert.deepEqual(
    await report.json(),
    new TypeScriptProject("example").analyze(files).diagnostics(),
  );
  const entry = module.symbols[0]?.id;
  assert.ok(entry);
  assert.deepEqual(await (await get(`functions?revision=${revision}`)).json(), [entry]);
  const path = `trace?revision=${revision}&entry=${encodeURIComponent(entry)}&direction=`;
  const trace = new TypeScriptProject("example")
    .analyze(files)
    .trace({ entry, direction: "forward" });
  assert.deepEqual(await (await get(path + "forward")).json(), trace);
  assert.equal((await get(path + "invalid")).status, 400);
  assert.equal((await get(path + "forward&criterion=missing")).status, 422);
  const fileLogicPath = `file-logic?revision=${revision}&id=${encodeURIComponent(module.id)}`;
  const fileLogicRes = await get(fileLogicPath);
  assert.equal(fileLogicRes.status, 200);
  const fileLogicJson = (await fileLogicRes.json()) as { functions: { name: string }[] };
  assert.equal(fileLogicJson.functions[0]?.name, "greeting");
  assert.equal((await get(`file-logic?revision=${revision}&id=hidden.ts`)).status, 404);
  const featuresPath = `features?revision=${revision}`;
  const featuresRes = await get(featuresPath);
  assert.equal(featuresRes.status, 200);
  const featuresJson = (await featuresRes.json()) as {
    intent: { modules: Record<string, { intent: string }> };
  };
  assert.ok(featuresJson.intent.modules[module.id]?.intent);
  const featureMapPath = `feature-map?revision=${revision}&query=greeting`;
  const featureMapRes = await get(featureMapPath);
  assert.equal(featureMapRes.status, 200);
  const featureMapJson = (await featureMapRes.json()) as { stages: { symbolName: string }[] };
  assert.equal(featureMapJson.stages[0]?.symbolName, "greeting");
  assert.equal((await get(`feature-map?revision=${revision}`)).status, 400);
  assert.equal((await get(`feature-map?revision=${revision}&query=doesnotexist`)).status, 422);
  const evoPath = `feature-evolution?revision=${revision}&query=entry`;
  const evoRes = await get(evoPath);
  assert.equal(evoRes.status, 200);
  const evoJson = (await evoRes.json()) as { rootPath: string; modules: { stage: string }[] };
  assert.equal(evoJson.rootPath, "entry.ts");
  assert.equal(evoJson.modules[0]?.stage, "final");
  assert.equal((await get(`feature-evolution?revision=${revision}`)).status, 400);
  assert.equal((await get(`feature-evolution?revision=${revision}&query=missing`)).status, 422);
  const diffRefsRes = await get(`diff-refs?revision=${revision}`);
  assert.equal(diffRefsRes.status, 200);
  const diffRefsJson = (await diffRefsRes.json()) as { available: boolean };
  assert.equal(typeof diffRefsJson.available, "boolean");
  assert.equal((await get(`diff?revision=${revision}&base=-bad-flag`)).status, 422);
  const source = `source?revision=${revision}&id=${encodeURIComponent(module.id)}`;
  assert.equal((await get(`source?revision=${revision}&id=hidden.ts`)).status, 404);
  assert.equal((await get("index?revision=" + revision)).status, 204);
  writeFileSync(join(root, "entry.ts"), "const broken = ;");
  assert.equal((await get("index")).status, 422);
  assert.equal(await (await get(source)).text(), files.get("entry.ts"));
  writeFileSync(join(root, "entry.ts"), "export const recovered = 1;");
  assert.equal((await get("index?revision=" + revision)).status, 200);
  assert.equal((await get(source)).status, 409);
  assert.equal((await get(fileLogicPath)).status, 409);
  assert.equal((await get(featuresPath)).status, 409);
  assert.equal((await get(evoPath)).status, 409);
  assert.equal((await get(`diff-refs?revision=${revision}`)).status, 409);
  assert.equal((await get(featureMapPath)).status, 409);
  assert.equal((await get(diagnostics)).status, 409);
  assert.equal((await get(path + "forward")).status, 409);

  // Workspace API: inspect active workspace, reject unsafe GitHub URLs, and switch to a zero-config JS repo.
  const wsRes = await get("workspaces");
  assert.equal(wsRes.status, 200);
  const wsJson = (await wsRes.json()) as { active: { name: string } };
  assert.equal(wsJson.active.name, "example");
  const badUrlRes = await fetch(url + "workspaces/open", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Sec-Fetch-Site": "same-origin",
      "X-CodeMap": "canvas",
    },
    body: JSON.stringify({ target: "https://user:pass@github.com/org/repo" }),
    signal: t.signal,
  });
  assert.equal(badUrlRes.status, 422);

  const jsRoot = mkdtempSync(join(tmpdir(), "codemap-jsrepo-"));
  t.after(() => rmSync(jsRoot, { recursive: true, force: true }));
  mkdirSync(join(jsRoot, "src", "routes"), { recursive: true });
  writeFileSync(
    join(jsRoot, "package.json"),
    JSON.stringify({ name: "plain-js-api", dependencies: { express: "^5.0.0" } }),
  );
  writeFileSync(join(jsRoot, "src", "util.js"), "export const sum = (a, b) => a + b;");
  writeFileSync(
    join(jsRoot, "src", "routes", "orders.routes.js"),
    "import { sum } from '../util.js'; export const total = () => sum(1, 2);",
  );
  const switchRes = await fetch(url + "workspaces/open", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Sec-Fetch-Site": "same-origin",
      "X-CodeMap": "canvas",
    },
    body: JSON.stringify({ target: jsRoot }),
    signal: t.signal,
  });
  assert.equal(switchRes.status, 200);
  const switched = (await switchRes.json()) as {
    frameworks: { id: string }[];
  };
  assert.ok(switched.frameworks.some((f) => f.id === "express"));
  const jsIndex = (await (await get("index")).json()) as { modules: { path: string }[] };
  assert.equal(jsIndex.modules.length, 2);

  // Switch live to a pure Python FastAPI repository (no tsconfig.json at all!).
  const pyRoot = mkdtempSync(join(tmpdir(), "codemap-pyrepo-"));
  t.after(() => rmSync(pyRoot, { recursive: true, force: true }));
  mkdirSync(join(pyRoot, "app", "routers"), { recursive: true });
  writeFileSync(join(pyRoot, "requirements.txt"), "fastapi==0.115.0\n");
  writeFileSync(
    join(pyRoot, "app", "billing.py"),
    "def compute_total(x):\n    if x < 0:\n        raise ValueError('neg')\n    return x * 2\n",
  );
  writeFileSync(
    join(pyRoot, "app", "routers", "checkout.py"),
    "from ..billing import compute_total\ndef handle(x):\n    return compute_total(x)\n",
  );
  const pySwitch = await fetch(url + "workspaces/open", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Sec-Fetch-Site": "same-origin",
      "X-CodeMap": "canvas",
    },
    body: JSON.stringify({ target: pyRoot }),
    signal: t.signal,
  });
  assert.equal(pySwitch.status, 200);
  const pySwitched = (await pySwitch.json()) as { frameworks: { id: string }[] };
  assert.ok(pySwitched.frameworks.some((f) => f.id === "fastapi"));
  const pyIndex = (await (await get("index")).json()) as {
    scope: string;
    revision: string;
    modules: { id: string; path: string }[];
  };
  assert.equal(pyIndex.scope, "python-project");
  assert.equal(pyIndex.modules.length, 2);
  const billingMod = pyIndex.modules.find((m) => m.path === "app/billing.py");
  assert.ok(billingMod);
  const pyLogic = (await (
    await get(
      `file-logic?revision=${encodeURIComponent(pyIndex.revision)}&id=${encodeURIComponent(billingMod.id)}`,
    )
  ).json()) as { functions: { name: string }[] };
  assert.equal(pyLogic.functions[0]?.name, "compute_total");
});

test("unified CLI handles help, version, and .gitignore filtering in project scans", async (t) => {
  const cliPath = resolve("apps/cli/dist/cli.js");
  const helpOut = execFileSync(process.execPath, [cliPath, "--help"], { encoding: "utf8" });
  assert.match(helpOut, /Google Maps for code/);
  assert.match(helpOut, /codemap mcp/);
  assert.match(helpOut, /codemap --blueprint/);

  const verOut = execFileSync(process.execPath, [cliPath, "--version"], { encoding: "utf8" });
  assert.match(verOut, /^codemap v\d+\.\d+\.\d+/);

  // Verify .gitignore skips ignored directories & files while indexing real sources
  const root = mkdtempSync(join(tmpdir(), "codemap-gitignore-"));
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "generated"), { recursive: true });
  writeFileSync(join(root, ".gitignore"), "# ignore generated\ngenerated/\n*.min.js\n");
  writeFileSync(join(root, "src", "app.js"), "export function main() { return 1; }\n");
  writeFileSync(join(root, "src", "bundle.min.js"), "export const x = 1;\n");
  writeFileSync(join(root, "generated", "schema.js"), "export const gen = 1;\n");

  const child = spawn(process.execPath, [cliPath, root, "--port", "0", "--no-open"], {
    env: { ...process.env, CODEMAP_PORT: "0" },
    timeout: 15000,
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const terminated = once(child, "exit");
      child.kill();
      await terminated;
    }
    rmSync(root, { recursive: true, force: true });
  });
  const [msg] = await once(child.stdout, "data", { signal: AbortSignal.timeout(8000) });
  const url = String(msg).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
  assert.ok(url);
  const idx = (await (
    await fetch(`${url}index`, {
      headers: { "Sec-Fetch-Site": "same-origin", "X-CodeMap": "canvas" },
      signal: t.signal,
    })
  ).json()) as { modules: { path: string }[] };
  assert.deepEqual(
    idx.modules.map((m) => m.path),
    ["src/app.js"],
  );

  // Verify POST /policy writes codemap.json while preserving existing workflows/roles
  writeFileSync(
    join(root, "codemap.json"),
    JSON.stringify({
      version: 1,
      boundaries: [],
      workflows: [{ name: "Main", file: "src/app.js", symbol: "main" }],
    }),
  );
  const savePolicyRes = await fetch(`${url}policy`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Sec-Fetch-Site": "same-origin",
      "X-CodeMap": "canvas",
    },
    body: JSON.stringify({
      boundaries: [
        { from: "src", to: "generated", level: "required", reason: "Keep src isolated." },
      ],
    }),
    signal: t.signal,
  });
  assert.equal(savePolicyRes.status, 200);
  const savedPolicy = JSON.parse(readFileSync(join(root, "codemap.json"), "utf8")) as {
    boundaries: { from: string; to: string }[];
    workflows: { name: string }[];
  };
  assert.equal(savedPolicy.boundaries.length, 1);
  assert.equal(savedPolicy.boundaries[0]?.from, "src");
  assert.equal(savedPolicy.workflows[0]?.name, "Main");

  // Verify codemap hooks install/status/uninstall cleanly preserves custom hook lines
  mkdirSync(join(root, ".git", "hooks"), { recursive: true });
  writeFileSync(join(root, ".git", "hooks", "pre-push"), "#!/bin/sh\necho custom-hook\n");
  const installOut = execFileSync(process.execPath, [cliPath, "hooks", "install"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.match(installOut, /Installed CodeMap pre-push hook/);
  const statusOut = execFileSync(process.execPath, [cliPath, "hooks", "status"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.match(statusOut, /installed/);
  const hookAfterInstall = readFileSync(join(root, ".git", "hooks", "pre-push"), "utf8");
  assert.match(hookAfterInstall, /echo custom-hook/);
  assert.match(hookAfterInstall, /codemap check/);

  const uninstallOut = execFileSync(process.execPath, [cliPath, "hooks", "uninstall"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.match(uninstallOut, /Removed CodeMap pre-push hook/);
  const hookAfterUninstall = readFileSync(join(root, ".git", "hooks", "pre-push"), "utf8");
  assert.match(hookAfterUninstall, /echo custom-hook/);
  assert.doesNotMatch(hookAfterUninstall, /codemap check/);
});
