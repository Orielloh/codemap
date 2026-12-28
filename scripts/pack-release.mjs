#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(rootDir, "release", "codemap");
const version = process.env["CODEMAP_VERSION"]?.trim() || "0.1.0";
const shouldPack = process.argv.includes("--pack");

function requireBuilt(dirPath) {
  if (!existsSync(dirPath)) {
    throw new Error(`Missing build output: ${dirPath}. Run "pnpm build" first.`);
  }
}

function readTypeScriptVersion() {
  const wsYaml = readFileSync(join(rootDir, "pnpm-workspace.yaml"), "utf8");
  const match = wsYaml.match(/typescript:\s*([^\s#]+)/);
  return match ? match[1] : "^5.9.3";
}

function copyJsOnly(srcDir, destDir) {
  mkdirSync(destDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const src = join(srcDir, entry.name);
    const dest = join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyJsOnly(src, dest);
    } else if (entry.name.endsWith(".js")) {
      cpSync(src, dest);
    }
  }
}

const cliDist = join(rootDir, "apps", "cli", "dist");
const canvasDir = join(rootDir, "apps", "canvas");
const canvasDist = join(canvasDir, "dist");
const airDist = join(rootDir, "packages", "air", "dist");
const tsDist = join(rootDir, "packages", "typescript-analysis", "dist");

requireBuilt(cliDist);
requireBuilt(canvasDist);
requireBuilt(airDist);
requireBuilt(tsDist);

rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(outDir, "dist", "assets", "canvas", "dist"), { recursive: true });
mkdirSync(join(outDir, "dist", "assets", "air"), { recursive: true });

// 1. Copy compiled CLI runtime
copyJsOnly(cliDist, join(outDir, "dist"));

// 2. Copy static canvas assets (HTML, CSS, compiled browser JS)
cpSync(join(canvasDir, "index.html"), join(outDir, "dist", "assets", "canvas", "index.html"));
for (const file of readdirSync(canvasDir)) {
  if (file.endsWith(".css")) {
    cpSync(join(canvasDir, file), join(outDir, "dist", "assets", "canvas", file));
  }
}
copyJsOnly(canvasDist, join(outDir, "dist", "assets", "canvas", "dist"));

// 2b. Copy self-contained MCP App HTML bundle (ui://codemap/atlas.html)
const mcpAppHtml = join(cliDist, "assets", "mcp-app", "atlas.html");
if (existsSync(mcpAppHtml)) {
  mkdirSync(join(outDir, "dist", "assets", "mcp-app"), { recursive: true });
  cpSync(mcpAppHtml, join(outDir, "dist", "assets", "mcp-app", "atlas.html"));
}

// 3. Copy compiled @codemap/air browser modules for importmap
copyJsOnly(airDist, join(outDir, "dist", "assets", "air"));

// 4. Bundle internal workspace packages cleanly under node_modules/@codemap/*
const bundledAirDir = join(outDir, "node_modules", "@codemap", "air");
copyJsOnly(airDist, join(bundledAirDir, "dist"));
writeFileSync(
  join(bundledAirDir, "package.json"),
  `${JSON.stringify(
    {
      name: "@codemap/air",
      version,
      type: "module",
      exports: { ".": { default: "./dist/index.js" } },
    },
    null,
    2,
  )}\n`,
);

const bundledTsDir = join(outDir, "node_modules", "@codemap", "typescript-analysis");
copyJsOnly(tsDist, join(bundledTsDir, "dist"));
writeFileSync(
  join(bundledTsDir, "package.json"),
  `${JSON.stringify(
    {
      name: "@codemap/typescript-analysis",
      version,
      type: "module",
      exports: { ".": { default: "./dist/index.js" } },
      dependencies: {
        "@codemap/air": version,
        typescript: readTypeScriptVersion(),
      },
    },
    null,
    2,
  )}\n`,
);

// 5. Copy docs & license
for (const doc of ["README.md", "LICENSE"]) {
  const src = join(rootDir, doc);
  if (existsSync(src)) cpSync(src, join(outDir, doc));
}

// 6. Write publishable npm package.json
const tsVersion = readTypeScriptVersion();
const pkg = {
  name: "codemap-dev",
  version,
  description:
    "Google Maps for code — local-first, deterministic architecture maps, plain-English logic flowcharts, interactive reconstruction, greenfield blueprints, and MCP server for AI coding agents.",
  homepage: "https://codemap.codemap-f74.workers.dev/",
  repository: {
    type: "git",
    url: "git+https://github.com/Orielloh/codemap.git",
  },
  bugs: {
    url: "https://github.com/Orielloh/codemap/issues",
  },
  author: "LightAll Innovations",
  license: "MIT",
  type: "module",
  engines: {
    node: ">=20.11.0",
  },
  bin: {
    "codemap-dev": "./dist/cli.js",
    codemap: "./dist/cli.js",
  },
  files: ["dist", "README.md", "LICENSE"],
  keywords: [
    "architecture",
    "code-visualization",
    "static-analysis",
    "mcp",
    "ai-agents",
    "typescript",
    "python",
    "go",
    "rust",
    "diagram",
    "blueprint",
  ],
  dependencies: {
    "@codemap/air": version,
    "@codemap/typescript-analysis": version,
    typescript: tsVersion,
  },
  bundledDependencies: ["@codemap/air", "@codemap/typescript-analysis"],
};

writeFileSync(join(outDir, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
console.log(`Built self-contained release package at ${outDir}`);

if (shouldPack) {
  const output =
    process.platform === "win32"
      ? execFileSync("cmd.exe", ["/c", "npm", "pack"], { cwd: outDir, encoding: "utf8" }).trim()
      : execFileSync("npm", ["pack"], { cwd: outDir, encoding: "utf8" }).trim();
  const tgzName = output.split(/\r?\n/).at(-1)?.trim() ?? "";
  if (tgzName) {
    const tgzPath = join(outDir, tgzName);
    const sizeKb = (statSync(tgzPath).size / 1024).toFixed(1);
    console.log(`Packed ${tgzPath} (${sizeKb} KiB)`);
  }
}
