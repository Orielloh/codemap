#!/usr/bin/env node
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  diffArchitectures,
  PolyglotProject,
  seedBlueprintFromIndex,
} from "@codemap/typescript-analysis";
import { projectPaths, readProject } from "../apps/cli/dist/read-selection.js";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(rootDir, "demo");
const snapshotsDir = join(outDir, "app", "snapshots");

function copyJsOnly(srcDir, destDir) {
  mkdirSync(destDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const src = join(srcDir, entry.name);
    const dest = join(destDir, entry.name);
    if (entry.isDirectory()) copyJsOnly(src, dest);
    else if (entry.name.endsWith(".js")) cpSync(src, dest);
  }
}

function buildSnapshot(id, name, displayTarget, filesMap, blueprintOverride, baseFilesMap) {
  const project = new PolyglotProject(name, undefined, { allowEmpty: true });
  const analysis = project.analyze(filesMap);
  const { index } = analysis;
  const sources = {};
  const logicFiles = {};
  const logicDirRel = `${id}-logic`;
  const logicDirAbs = join(snapshotsDir, logicDirRel);
  mkdirSync(logicDirAbs, { recursive: true });

  let logicIdx = 0;
  for (const mod of index.modules) {
    const text = filesMap.get(mod.path);
    if (text !== undefined) sources[mod.id] = text;
    try {
      const data = analysis.fileLogic(mod.id);
      const rel = `${logicDirRel}/m${logicIdx++}.json`;
      writeFileSync(join(snapshotsDir, rel), JSON.stringify(data));
      logicFiles[mod.id] = rel;
    } catch {
      // Some declaration/empty modules have no function logic diagram.
    }
  }

  const diagnostics = analysis.diagnostics();
  const features = analysis.featureCatalog();
  const blueprint = blueprintOverride ?? seedBlueprintFromIndex(index, features.intent);

  let diff;
  if (baseFilesMap) {
    const baseProject = new PolyglotProject(name, undefined, { allowEmpty: true });
    const baseIndex = baseProject.index(baseFilesMap);
    const boundaries = diagnostics.boundaries.map(({ from, to, level, reason }) => ({
      from,
      to,
      level,
      reason,
    }));
    diff = diffArchitectures(baseIndex, index, "v1.0 Baseline", "Current Showcase", boundaries);
  }

  return {
    id,
    name,
    displayTarget,
    frameworks: analysis.frameworks,
    index,
    sources,
    logicFiles,
    diagnostics,
    features,
    blueprint,
    ...(diff ? { diff } : {}),
  };
}

// Curated Polyglot SaaS showcase (TypeScript + Python FastAPI + Go + Rust + live Blueprint!)
function createPolyglotShowcaseFiles() {
  const current = new Map([
    [
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: { target: "ES2023", module: "NodeNext", moduleResolution: "NodeNext" },
        include: ["web/**/*.ts"],
      }),
    ],
    [
      "package.json",
      JSON.stringify({
        name: "acme-cloud",
        dependencies: { next: "15.1.0", react: "19.0.0" },
      }),
    ],
    [
      "codemap.json",
      JSON.stringify({
        version: 1,
        boundaries: [
          {
            from: "web/core",
            to: "web/app",
            level: "required",
            reason: "Core UI types must stay independent of pages.",
          },
        ],
      }),
    ],
    [
      "web/core/types.ts",
      `export interface Order {
  readonly id: string;
  readonly amountCents: number;
  readonly currency: string;
}

export function formatMoney(cents: number, currency: string): string {
  if (cents < 0) {
    throw new Error("Amount cannot be negative");
  }
  return \`\${currency} \${(cents / 100).toFixed(2)}\`;
}
`,
    ],
    [
      "web/hooks/useCheckout.ts",
      `import { formatMoney, type Order } from "../core/types.js";

export function useCheckout(order: Order) {
  if (order.amountCents === 0) {
    return { ready: false, label: "Free" };
  }
  return { ready: true, label: formatMoney(order.amountCents, order.currency) };
}
`,
    ],
    [
      "web/app/billing/page.ts",
      `import type { Order } from "../../core/types.js";
import { useCheckout } from "../../hooks/useCheckout.js";

export function BillingPage(order: Order): string {
  const state = useCheckout(order);
  if (!state.ready) {
    return "No payment required";
  }
  return \`Pay \${state.label}\`;
}
`,
    ],
    ["services/billing/requirements.txt", "fastapi==0.115.0\npydantic>=2.0\n"],
    [
      "services/billing/models/invoice.py",
      `def build_invoice(order_id, cents):
    if cents <= 0:
        raise ValueError("Invoice total must be positive")
    return {"order_id": order_id, "cents": cents}
`,
    ],
    [
      "services/billing/routers/checkout.py",
      `from fastapi import APIRouter
from ..models.invoice import build_invoice

def post_checkout(order_id, cents):
    invoice = build_invoice(order_id, cents)
    return {"ok": True, "invoice": invoice}
`,
    ],
    [
      "services/auth/go.mod",
      "module acme.dev/auth\n\ngo 1.23\n\nrequire github.com/gin-gonic/gin v1.10.0\n",
    ],
    [
      "services/auth/token/jwt.go",
      `package token

func VerifyToken(raw string) bool {
	if raw == "" {
		return false
	}
	return len(raw) > 12
}
`,
    ],
    [
      "services/auth/handlers/auth_handler.go",
      `package handlers

import "acme.dev/auth/token"

func HandleLogin(raw string) string {
	if !token.VerifyToken(raw) {
		return "unauthorized"
	}
	return "ok"
}
`,
    ],
    [
      "services/ledger/Cargo.toml",
      '[package]\nname = "ledger"\nversion = "0.1.0"\n\n[dependencies]\naxum = "0.7"\n',
    ],
    [
      "services/ledger/src/balance.rs",
      `pub fn apply_delta(balance: i64, delta: i64) -> Result<i64, &'static str> {
    if balance + delta < 0 {
        return Err("insufficient funds");
    }
    Ok(balance + delta)
}
`,
    ],
    [
      "services/ledger/src/main.rs",
      `mod balance;
use crate::balance::apply_delta;

pub fn post_transfer(current: i64, delta: i64) -> i64 {
    apply_delta(current, delta).unwrap_or(0)
}
`,
    ],
  ]);

  // Baseline for an interactive Changes diff showcase (before ledger service was added)
  const baseline = new Map(current);
  baseline.delete("services/ledger/Cargo.toml");
  baseline.delete("services/ledger/src/balance.rs");
  baseline.delete("services/ledger/src/main.rs");

  const blueprint = {
    schemaVersion: 1,
    title: "Acme Cloud Polyglot Blueprint",
    description:
      "Multi-language SaaS architecture spanning Next.js UI, Python FastAPI billing, Go auth, and Rust ledger — with one planned notification service ready to build next.",
    updatedAt: new Date().toISOString(),
    layers: ["core", "services", "api", "web"],
    modules: [
      {
        id: "web-types",
        path: "web/core/types.ts",
        layer: "core",
        role: "foundation",
        intent: "Shared TypeScript money & order domain contracts.",
        exports: ["Order", "formatMoney"],
        functions: [{ name: "formatMoney", intent: "Format integer cents into display currency." }],
      },
      {
        id: "ledger-balance",
        path: "services/ledger/src/balance.rs",
        layer: "core",
        role: "domain",
        intent: "Rust double-entry balance validation engine.",
        functions: [{ name: "apply_delta", intent: "Reject negative balances atomically." }],
      },
      {
        id: "auth-token",
        path: "services/auth/token/jwt.go",
        layer: "services",
        role: "service",
        intent: "Go token verification primitive.",
        functions: [{ name: "VerifyToken", intent: "Verify caller bearer token." }],
      },
      {
        id: "billing-router",
        path: "services/billing/routers/checkout.py",
        layer: "api",
        role: "interface",
        intent: "Python FastAPI checkout endpoint.",
        functions: [{ name: "post_checkout", intent: "Create invoice for checkout request." }],
      },
      {
        id: "web-billing-page",
        path: "web/app/billing/page.ts",
        layer: "web",
        role: "entrypoint",
        intent: "Customer-facing Next.js billing page.",
        functions: [{ name: "BillingPage", intent: "Render checkout summary and payment button." }],
      },
      {
        id: "notify-worker",
        path: "services/notify/worker.ts",
        layer: "services",
        role: "service",
        intent: "Planned transactional receipt & webhook dispatcher (next to implement).",
        functions: [
          { name: "dispatchReceipt", intent: "Send receipt email after invoice creation." },
        ],
      },
    ],
    links: [
      { from: "web-types", to: "web-billing-page", reason: "Supplies Order types" },
      {
        from: "billing-router",
        to: "notify-worker",
        reason: "Triggers receipt email after checkout",
      },
    ],
    rules: [
      {
        from: "web/core",
        to: "web/app",
        reason: "Core domain types must stay independent of UI pages.",
      },
    ],
  };

  return { current, baseline, blueprint };
}

// Prepare clean demo directory:
//   demo/               -> Landing page (Three.js hero), /docs/, /llms.txt, /agent-instructions.md
//   demo/app/           -> Full interactive static CodeMap Canvas app
const appDir = join(outDir, "app");
const appSnapshotsDir = join(appDir, "snapshots");

rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(appDir, "dist"), { recursive: true });
mkdirSync(join(appDir, "air"), { recursive: true });
mkdirSync(appSnapshotsDir, { recursive: true });

// 1. Copy public landing page, docs, Three.js hero, and agent instruction files from site/
const siteDir = join(rootDir, "site");
cpSync(siteDir, outDir, { recursive: true });

// 2. Copy static Canvas UI & Air browser bundle into demo/app/
const canvasDir = join(rootDir, "apps", "canvas");
const rawHtml = readFileSync(join(canvasDir, "index.html"), "utf8");
const demoImportMap = JSON.stringify({ imports: { "@codemap/air": "./air/index.js" } });
const demoHtml = rawHtml
  .replace('href="/canvas.css"', 'href="./canvas.css"')
  .replace('href="/trace.css"', 'href="./trace.css"')
  .replace('href="/health.css"', 'href="./health.css"')
  .replace('href="/sandbox.css"', 'href="./sandbox.css"')
  .replace('src="/dist/index.js"', 'src="./dist/index.js"')
  .replace(
    '<div class="brand">',
    '<a class="brand" href="../" title="Back to CodeMap Home & Docs" style="text-decoration:none;color:inherit">',
  )
  .replace("CodeMap</div>", "CodeMap</a>")
  .replace(
    "<!--workspace-imports-->",
    `<meta name="codemap-demo" content="1">\n  <script type="importmap">${demoImportMap}</script>`,
  );
writeFileSync(join(appDir, "index.html"), demoHtml);

for (const file of readdirSync(canvasDir)) {
  if (file.endsWith(".css")) {
    cpSync(join(canvasDir, file), join(appDir, file));
  }
}
copyJsOnly(join(canvasDir, "dist"), join(appDir, "dist"));
copyJsOnly(join(rootDir, "packages", "air", "dist"), join(appDir, "air"));

// 3. Generate showcase snapshots inside demo/app/snapshots/
const poly = createPolyglotShowcaseFiles();
const polySnapshot = buildSnapshot(
  "acme-polyglot-saas",
  "acme-polyglot-saas",
  "Demo · TypeScript + Python + Go + Rust SaaS",
  poly.current,
  poly.blueprint,
  poly.baseline,
);

const codemapPaths = projectPaths(rootDir, false, false).sort();
const codemapFiles = readProject(codemapPaths, rootDir);
const codemapSnapshot = buildSnapshot(
  "codemap",
  "codemap",
  "Demo · CodeMap TypeScript Monorepo",
  codemapFiles,
);

const manifest = [];
for (const snap of [polySnapshot, codemapSnapshot]) {
  const filename = `${snap.id}.json`;
  const target = join(appSnapshotsDir, filename);
  writeFileSync(target, JSON.stringify(snap));
  const kb = (statSync(target).size / 1024).toFixed(1);
  console.log(`Built demo snapshot ${filename} (${snap.index.modules.length} modules, ${kb} KiB)`);
  manifest.push({
    id: snap.id,
    name: snap.name,
    displayTarget: snap.displayTarget,
    file: filename,
    frameworks: snap.frameworks,
  });
}
writeFileSync(join(appSnapshotsDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
writeFileSync(
  join(outDir, "_headers"),
  [
    "/*",
    "  X-Content-Type-Options: nosniff",
    "  X-Frame-Options: DENY",
    "  Referrer-Policy: strict-origin-when-cross-origin",
    "",
    "/llms.txt",
    "  Content-Type: text/markdown; charset=utf-8",
    "  Cache-Control: public, max-age=300",
    "",
    "/agent-instructions.md",
    "  Content-Type: text/markdown; charset=utf-8",
    "  Cache-Control: public, max-age=300",
    "",
    "/app/snapshots/*",
    "  Cache-Control: public, max-age=300",
    "",
    "/app/air/*",
    "  Cache-Control: public, max-age=3600",
    "",
    "/app/dist/*",
    "  Cache-Control: public, max-age=3600",
    "",
  ].join("\n"),
);
console.log(`Static web site & demo ready at ${outDir}`);
