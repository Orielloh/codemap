import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import {
  AnalysisInputError,
  diffArchitectures,
  TypeScriptProject,
} from "@codemap/typescript-analysis";
import { listGitDiffRefs, readGitProjectFiles } from "./git-diff.js";
import { projectPaths, readProject } from "./read-selection.js";

const [repository = "codemap", config] = process.argv.slice(2);
const project = new TypeScriptProject(repository, config);
const assets = new URL("../../canvas/", import.meta.url);
const air = new URL("../../../packages/air/dist/", import.meta.url);
const imports = JSON.stringify({ imports: { "@codemap/air": "/air/index.js" } });
const importHash = createHash("sha256").update(imports).digest("base64");
const port = Number(process.env["CODEMAP_PORT"] ?? 4173);
const host = "127.0.0.1";
let current:
  | {
      stamp: string;
      revision: string;
      json: string;
      diagnostics?: string;
      features?: string;
      diffs: Map<string, string>;
      sources: Map<string, string>;
      analysis: ReturnType<TypeScriptProject["analyze"]>;
    }
  | undefined;

function refresh(force: boolean) {
  const paths = projectPaths().sort();
  const hash = createHash("sha256");
  for (const path of paths) {
    const stat = lstatSync(path);
    hash.update(JSON.stringify([path, stat.size, stat.mtimeMs, stat.ctimeMs]));
  }
  const stamp = hash.digest("hex");
  if (!force && current?.stamp === stamp) return current;
  const files = readProject(paths);
  const analysis = project.analyze(files);
  const { index } = analysis;
  const sources = new Map<string, string>();
  for (const module of index.modules) {
    const text = files.get(module.path);
    if (text === undefined) throw new Error("Index and capture disagree.");
    sources.set(module.id, text);
  }
  current = {
    stamp,
    revision: index.revision,
    json: JSON.stringify(index),
    diffs: new Map(),
    sources,
    analysis,
  };
  return current;
}

const server = createServer((req, res) => {
  function send(code: number, body: string, type = "text/plain") {
    res.writeHead(code, {
      "Content-Type": `${type}; charset=utf-8`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": `default-src 'none'; script-src 'self' 'sha256-${importHash}'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'`,
    });
    res.end(body);
  }
  const address = server.address();
  if (
    !address ||
    typeof address === "string" ||
    req.headers.host !== `${host}:${address.port}` ||
    req.method !== "GET"
  ) {
    return send(403, "Forbidden");
  }
  if (!req.url?.startsWith("/") || req.url.startsWith("//")) return send(400, "Invalid URL");
  const url = new URL(`http://${req.headers.host}${req.url}`);
  const path = url.pathname;
  try {
    if (path === "/") {
      const html = readFileSync(new URL("index.html", assets), "utf8");
      return send(
        200,
        html.replace("<!--workspace-imports-->", `<script type="importmap">${imports}</script>`),
        "text/html",
      );
    }
    if (/^\/air\/[a-z-]+\.js$/.test(path)) {
      return send(200, readFileSync(new URL(path.slice(5), air), "utf8"), "text/javascript");
    }
    if (
      path === "/sandbox.css" ||
      path === "/canvas.css" ||
      path === "/trace.css" ||
      path === "/health.css" ||
      /^\/dist\/[a-z-]+\.js$/.test(path)
    ) {
      const file = path.slice(1);
      return send(
        200,
        readFileSync(new URL(file, assets), "utf8"),
        path.endsWith(".js") ? "text/javascript" : "text/css",
      );
    }
    // A foreign site cannot send this non-simple header without a successful CORS preflight.
    if (req.headers["x-codemap"] !== "canvas" || req.headers["sec-fetch-site"] !== "same-origin")
      return send(403, "Forbidden");
    if (path === "/index") {
      const snapshot = refresh(url.searchParams.has("force"));
      if (snapshot.revision === url.searchParams.get("revision")) return send(204, "");
      return send(200, snapshot.json, "application/json");
    }
    if (
      path === "/source" ||
      path === "/functions" ||
      path === "/trace" ||
      path === "/diagnostics" ||
      path === "/file-logic" ||
      path === "/features" ||
      path === "/feature-evolution" ||
      path === "/feature-map" ||
      path === "/diff-refs" ||
      path === "/diff"
    ) {
      if (!current || current.revision !== url.searchParams.get("revision"))
        return send(409, "Revision changed. Refresh the map.");
      if (path === "/diagnostics") {
        current.diagnostics ??= JSON.stringify(current.analysis.diagnostics());
        return send(200, current.diagnostics, "application/json");
      }
      if (path === "/diff-refs") {
        return send(200, JSON.stringify(listGitDiffRefs()), "application/json");
      }
      if (path === "/diff") {
        const requestedBase = url.searchParams.get("base");
        const refsInfo = requestedBase ? undefined : listGitDiffRefs();
        const baseRef = requestedBase || refsInfo?.defaultBase;
        if (!baseRef) {
          return send(422, "No git history available to compare against.");
        }
        const cached = current.diffs.get(baseRef);
        if (cached) return send(200, cached, "application/json");
        const snapshot = readGitProjectFiles(baseRef);
        const baseProject = new TypeScriptProject(repository, config);
        const baseIndex = baseProject.index(snapshot.files);
        const diff = diffArchitectures(
          baseIndex,
          current.analysis.index,
          snapshot.label,
          refsInfo?.dirty ? "Working tree" : "Current",
        );
        const payload = JSON.stringify(diff);
        if (current.diffs.size > 12) current.diffs.clear();
        current.diffs.set(baseRef, payload);
        return send(200, payload, "application/json");
      }
      if (path === "/features") {
        current.features ??= JSON.stringify(current.analysis.featureCatalog());
        return send(200, current.features, "application/json");
      }
      if (path === "/feature-evolution") {
        const moduleId = url.searchParams.get("module");
        const entry = url.searchParams.get("entry");
        const query = url.searchParams.get("query");
        const title = url.searchParams.get("title");
        if (!moduleId && !entry && !query) return send(400, "Expected a module, entry, or query.");
        const evo = current.analysis.featureEvolution({
          ...(moduleId ? { moduleId } : {}),
          ...(entry ? { entry } : {}),
          ...(query ? { query } : {}),
          ...(title ? { title } : {}),
        });
        return send(200, JSON.stringify(evo), "application/json");
      }
      if (path === "/feature-map") {
        const entry = url.searchParams.get("entry");
        const query = url.searchParams.get("query");
        const title = url.searchParams.get("title");
        if (!entry && !query) return send(400, "Expected an entry or query.");
        const map = current.analysis.featureMap({
          ...(entry ? { entry } : {}),
          ...(query ? { query } : {}),
          ...(title ? { title } : {}),
        });
        return send(200, JSON.stringify(map), "application/json");
      }
      if (path === "/functions")
        return send(200, JSON.stringify(current.analysis.functions), "application/json");
      if (path === "/file-logic") {
        const id = url.searchParams.get("id") ?? "";
        if (!current.sources.has(id)) return send(404, "Module unavailable.");
        return send(200, JSON.stringify(current.analysis.fileLogic(id)), "application/json");
      }
      if (path === "/trace") {
        const entry = url.searchParams.get("entry");
        const direction = url.searchParams.get("direction");
        const criterion = url.searchParams.get("criterion");
        if (!entry || (direction !== "forward" && direction !== "reverse" && direction !== "both"))
          return send(400, "Expected a trace entry and direction.");
        const trace = current.analysis.trace({
          entry,
          direction,
          ...(criterion === null ? {} : { criterion }),
        });
        return send(200, JSON.stringify(trace), "application/json");
      }
      const source = current.sources.get(url.searchParams.get("id") ?? "");
      return source === undefined ? send(404, "Module unavailable.") : send(200, source);
    }
    return send(404, "Not found");
  } catch (error) {
    if (error instanceof AnalysisInputError) return send(422, error.message);
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return send(404, "File unavailable.");
    console.error("Canvas request failed", error instanceof Error ? error.name : "Unknown error");
    return send(500, "Unable to load the local project.");
  }
});
server.listen(port, host, () => {
  const address = server.address();
  if (address && typeof address !== "string")
    console.log(`CodeMap at http://${host}:${address.port}/`);
});
