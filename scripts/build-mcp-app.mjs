import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outFile = resolve(root, "apps/cli/dist/assets/mcp-app/atlas.html");

const bundledJs = await build({
  entryPoints: [resolve(root, "mcp-app/entry.ts")],
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  write: false,
  platform: "browser",
  alias: {
    "@codemap/air": resolve(root, "packages/air/dist/index.js"),
  },
});

const rawCss = [
  "apps/canvas/canvas.css",
  "apps/canvas/trace.css",
  "apps/canvas/health.css",
  "apps/canvas/sandbox.css",
]
  .map((rel) => readFileSync(resolve(root, rel), "utf8"))
  .join("\n");

const bundledCss = await build({
  stdin: { contents: rawCss, loader: "css", resolveDir: resolve(root, "apps/canvas") },
  bundle: false,
  minify: true,
  write: false,
});

const safeCss = (bundledCss.outputFiles[0]?.text ?? "").replace(/<\/style/gi, "<\\/style");
const safeJs = (bundledJs.outputFiles[0]?.text ?? "")
  .replace(/<\/script/gi, "<\\/script")
  .replace(/<!--/g, "<\\!--");

// Transform the REAL apps/canvas/index.html into a single zero-external-request MCP App bundle.
// IMPORTANT: Use a replacer function `() => ...` so `$&`, `$'`, and `` $` `` inside minified JS
// (e.g. Zod / MCP SDK) are NEVER expanded as String.prototype.replace() patterns!
let html = readFileSync(resolve(root, "apps/canvas/index.html"), "utf8");
html = html.replace(/<link rel="stylesheet" href="\/[^"]+">\s*/g, "");
html = html.replace(/<!--workspace-imports-->\s*/g, "");
const scriptTag = '<script type="module" src="/dist/index.js"></script>';
if (!html.includes(scriptTag)) {
  throw new Error(`Expected ${scriptTag} in apps/canvas/index.html`);
}
html = html.replace(scriptTag, () => `<style>${safeCss}</style>`);
html = html.replace(/<\/body>/i, () => `<script type="module">${safeJs}</script>\n</body>`);

// Sanity check: ensure the bundled inline script never contains an unescaped closing </script> tag.
const scriptCloseCount = (html.match(/<\/script>/gi) ?? []).length;
if (scriptCloseCount !== 1) {
  throw new Error(`Expected exactly 1 </script> tag in atlas.html, found ${scriptCloseCount}`);
}

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, html, "utf8");
console.log(
  `Built unified CodeMap MCP App at ${outFile} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KiB)`,
);
