import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const mcpEntry = resolve("apps/cli/dist/mcp.js");

function runMcpSession(cwd: string, messages: readonly unknown[], args: string[] = ["fixture"]) {
  return new Promise<{ responses: Record<string, unknown>[]; stderr: string; code: number | null }>(
    (resolvePromise, rejectPromise) => {
      const child = spawn(process.execPath, [mcpEntry, ...args], {
        cwd,
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("error", rejectPromise);
      child.on("close", (code) => {
        const lines = stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        const responses = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
        resolvePromise({ responses, stderr, code });
      });
      for (const message of messages) {
        child.stdin.write(
          typeof message === "string" ? `${message}\n` : `${JSON.stringify(message)}\n`,
        );
      }
      child.stdin.end();
    },
  );
}

test("MCP server handles lifecycle, read-only architectural tools, impact, and errors cleanly", async () => {
  const root = mkdtempSync(join(tmpdir(), "codemap-mcp-"));
  try {
    writeFileSync(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
        },
        include: ["*.ts"],
      }),
    );
    writeFileSync(
      join(root, "codemap.json"),
      JSON.stringify({
        version: 1,
        boundaries: [
          { from: "pricing.ts", to: "checkout.ts", level: "required", reason: "No upward import." },
        ],
        workflows: [{ name: "Checkout", file: "checkout.ts", symbol: "checkout" }],
        roles: [{ file: "checkout.ts", kind: "external", reason: "Entry point." }],
      }),
    );
    writeFileSync(
      join(root, "pricing.ts"),
      `export function price(units: number) { return units > 5 ? units * 8 : units * 10; }\n`,
    );
    writeFileSync(
      join(root, "checkout.ts"),
      `import { price } from "./pricing.js";\nexport function checkout(units: number) { return price(units); }\n`,
    );

    const { responses, stderr, code } = await runMcpSession(root, [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", clientInfo: { name: "test", version: "1.0" } },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "ping" },
      { jsonrpc: "2.0", id: 3, method: "tools/list" },
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "codemap_overview", arguments: {} },
      },
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "codemap_search", arguments: { query: "price", kind: "symbol" } },
      },
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "codemap_inspect_module", arguments: { module: "checkout.ts" } },
      },
      {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "codemap_trace", arguments: { file: "checkout.ts", symbol: "checkout" } },
      },
      {
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: { name: "codemap_diagnostics", arguments: {} },
      },
      {
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: {
          name: "codemap_impact",
          arguments: { target: "module:fixture/pricing.ts#price" },
        },
      },
      {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "codemap_inspect_module", arguments: { module: "missing.ts" } },
      },
      {
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: "codemap_feature_map", arguments: { query: "Checkout" } },
      },
      {
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: {
          name: "codemap_plan_move",
          arguments: { module: "pricing.ts", targetFolder: "billing" },
        },
      },
      { jsonrpc: "2.0", id: 11, method: "unknown/method" },
      "{not-json",
    ]);

    assert.equal(code, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(responses.length, 14);

    const byId = new Map(responses.map((r) => [r["id"], r]));
    function resultOf(id: number): Record<string, unknown> {
      const response = byId.get(id);
      assert.ok(response && typeof response["result"] === "object" && response["result"] !== null);
      return response["result"] as Record<string, unknown>;
    }
    function structuredOf<T>(id: number): T {
      const result = resultOf(id);
      assert.ok(
        typeof result["structuredContent"] === "object" && result["structuredContent"] !== null,
      );
      return result["structuredContent"] as T;
    }

    assert.equal(resultOf(1)["protocolVersion"], "2025-03-26");
    assert.deepEqual(resultOf(1)["capabilities"], { tools: {}, resources: {} });

    const toolsList = resultOf(3)["tools"] as { name: string }[];
    assert.deepEqual(
      toolsList.map((t) => t.name),
      [
        "codemap_overview",
        "codemap_search",
        "codemap_inspect_module",
        "codemap_trace",
        "codemap_diagnostics",
        "codemap_impact",
        "codemap_feature_map",
        "codemap_diff",
        "codemap_plan_move",
        "codemap_blueprint_read",
        "codemap_blueprint_upsert",
        "codemap_blueprint_verify",
        "codemap_focus",
        "codemap_tour",
        "codemap_seams",
        "codemap_hotspots",
        "codemap_feature_story",
        "codemap_open_workspace",
        "codemap_open_atlas",
        "codemap_app_snapshot",
        "codemap_app_capability",
        "codemap_app_module_logic",
        "codemap_app_rpc",
      ],
    );

    const overview = structuredOf<{
      counts: { modules: number };
      folders: { path: string; cohesion: number | null }[];
      misplacedModules: unknown[];
      platformFeatures: { title: string }[];
    }>(4);
    assert.equal(overview.counts.modules, 2);
    assert.equal(overview.folders[0]?.path, ".");
    assert.equal(overview.folders[0]?.cohesion, 100);
    assert.deepEqual(overview.misplacedModules, []);
    assert.ok(overview.platformFeatures.length >= 1);

    const search = structuredOf<{ matches: { id: string }[] }>(5);
    assert.equal(search.matches[0]?.id, "module:fixture/pricing.ts#price");

    const inspect = structuredOf<{
      outgoing: { target: string }[];
      profile: { workflows: string[] };
    }>(6);
    assert.equal(inspect.outgoing[0]?.target, "pricing.ts");
    assert.deepEqual(inspect.profile.workflows, ["Checkout"]);

    const trace = structuredOf<{ callEdges: { from: string; to: string; sites: number }[] }>(7);
    assert.deepEqual(trace.callEdges, [
      {
        from: "module:fixture/checkout.ts#checkout",
        to: "module:fixture/pricing.ts#price",
        sites: 1,
      },
    ]);

    const diag = structuredOf<{
      summary: { matchedFindings: number };
      boundaries: { matches: number }[];
      findings: { rule: string }[];
    }>(8);
    assert.equal(diag.summary.matchedFindings, 1);
    assert.equal(diag.findings[0]?.rule, "wrapper");
    assert.equal(diag.boundaries[0]?.matches, 0);

    const impact = structuredOf<{
      directImporters: string[];
      reverseCallers: { symbols: string[] };
      affectedWorkflows: string[];
    }>(9);
    assert.deepEqual(impact.directImporters, ["checkout.ts"]);
    assert.deepEqual(impact.reverseCallers.symbols, ["module:fixture/checkout.ts#checkout"]);
    assert.deepEqual(impact.affectedWorkflows, ["Checkout"]);

    assert.equal(resultOf(10)["isError"], true);

    const fmap = structuredOf<{
      title: string;
      stages: { symbolName: string }[];
      evolution: {
        rootPath: string;
        maxLayer: number;
        modules: { path: string; layer: number; stage: string }[];
      };
    }>(12);
    assert.equal(fmap.title, "Checkout");
    assert.deepEqual(
      fmap.stages.map((s) => s.symbolName),
      ["checkout", "price"],
    );
    assert.equal(fmap.evolution.rootPath, "checkout.ts");
    assert.equal(fmap.evolution.maxLayer, 1);
    assert.deepEqual(
      fmap.evolution.modules.map((m) => [m.path, m.layer, m.stage]),
      [
        ["pricing.ts", 0, "foundation"],
        ["checkout.ts", 1, "final"],
      ],
    );

    const planRes = structuredOf<{
      plan: {
        moves: { fromPath: string; toPath: string }[];
        rewrites: { oldSpecifier: string; newSpecifier: string }[];
      };
      brief: string;
    }>(13);
    assert.equal(planRes.plan.moves[0]?.fromPath, "pricing.ts");
    assert.equal(planRes.plan.moves[0]?.toPath, "billing/pricing.ts");
    assert.equal(planRes.plan.rewrites[0]?.oldSpecifier, "./pricing.js");
    assert.equal(planRes.plan.rewrites[0]?.newSpecifier, "./billing/pricing.js");
    assert.match(planRes.brief, /Architectural Refactor Plan/);

    const methodNotFound = byId.get(11)?.["error"] as { code: number } | undefined;
    assert.equal(methodNotFound?.code, -32601);

    const parseError = responses.find((r) => r["id"] === null)?.["error"] as
      | { code: number }
      | undefined;
    assert.equal(parseError?.code, -32700);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("MCP blueprint tools support greenfield co-design from empty folder to verified implementation", async () => {
  const root = mkdtempSync(join(tmpdir(), "codemap-greenfield-"));
  try {
    // Session 1: brand-new empty folder (0 code files, no tsconfig!)
    const first = await runMcpSession(
      root,
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "codemap_blueprint_read", arguments: {} },
        },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "codemap_blueprint_upsert",
            arguments: {
              title: "Greenfield App",
              template: "cli-engine",
            },
          },
        },
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "codemap_blueprint_verify", arguments: {} },
        },
      ],
      ["greenfield"],
    );
    assert.equal(first.code, 0, first.stderr);
    const byId1 = new Map(first.responses.map((r) => [r["id"], r]));
    function structuredFrom<T>(map: Map<unknown, Record<string, unknown>>, id: number): T {
      const resp = map.get(id);
      assert.ok(resp && typeof resp["result"] === "object" && resp["result"] !== null);
      const result = resp["result"] as Record<string, unknown>;
      assert.ok(
        typeof result["structuredContent"] === "object" && result["structuredContent"] !== null,
      );
      return result["structuredContent"] as T;
    }

    const readRes = structuredFrom<{ exists: boolean }>(byId1, 1);
    assert.equal(readRes.exists, false);

    const upsertRes = structuredFrom<{ saved: boolean; blueprint: { modules: unknown[] } }>(
      byId1,
      2,
    );
    assert.equal(upsertRes.saved, true);
    assert.equal(upsertRes.blueprint.modules.length, 3);

    const verify0 = structuredFrom<{
      passed: boolean;
      completionPercent: number;
      nextRecommendedStep: { id: string } | null;
    }>(byId1, 3);
    assert.equal(verify0.passed, false);
    assert.equal(verify0.completionPercent, 0);
    assert.equal(verify0.nextRecommendedStep?.id, "core-model");

    // Now write the foundation file (src/core/model.ts) + minimal tsconfig.json
    mkdirSync(join(root, "src", "core"), { recursive: true });
    writeFileSync(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { target: "ES2023", module: "NodeNext", moduleResolution: "NodeNext" },
        include: ["src/**/*.ts"],
      }),
    );
    writeFileSync(
      join(root, "src", "core", "model.ts"),
      `export interface Model { id: string }\nexport function parseModel(id: string): Model { return { id }; }\n`,
    );

    // Session 2: verify blueprint reconciliation flips core-model -> implemented and recommends engine-runner!
    const second = await runMcpSession(
      root,
      [
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "codemap_blueprint_verify", arguments: {} },
        },
      ],
      ["greenfield"],
    );
    assert.equal(second.code, 0, second.stderr);
    const byId2 = new Map(second.responses.map((r) => [r["id"], r]));
    const verify1 = structuredFrom<{
      completionPercent: number;
      nextRecommendedStep: { id: string } | null;
      reconciliation: { implementedCount: number; plannedCount: number };
    }>(byId2, 4);
    assert.equal(verify1.reconciliation.implementedCount, 1);
    assert.equal(verify1.reconciliation.plannedCount, 2);
    assert.equal(verify1.completionPercent, 33);
    assert.equal(verify1.nextRecommendedStep?.id, "engine-runner");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
