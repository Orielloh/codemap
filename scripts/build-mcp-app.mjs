#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entryTs = join(rootDir, "mcp-app", "atlas.ts");
const entryCss = join(rootDir, "mcp-app", "atlas.css");
const outFile = join(rootDir, "apps", "cli", "dist", "assets", "mcp-app", "atlas.html");

const result = await build({
  entryPoints: [entryTs],
  bundle: true,
  minify: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  write: false,
});

const jsBundle = result.outputFiles?.[0]?.text ?? "";
const cssText = readFileSync(entryCss, "utf8");

// Escape closing script tags safely for inline single-file HTML bundle
const safeJs = jsBundle.replace(/<\/script>/gi, "<\\/script>");
const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>CodeMap Atlas</title>
  <style>${cssText}</style>
</head>
<body>
  <script type="module">${safeJs}</script>
</body>
</html>
`;

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, html, "utf8");
console.log(
  `Built self-contained MCP App at ${outFile} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KiB)`,
);
