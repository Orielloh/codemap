import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, type FSWatcher, lstatSync, readFileSync, watch } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AnalysisInputError,
  analyzeRuntimeSeams,
  type BlueprintTemplateId,
  buildCapabilityMap,
  buildCustomFeatureStory,
  diffArchitectures,
  discoverProductCapabilities,
  PolyglotProject,
  reconcileBlueprint,
} from "@codemap/typescript-analysis";
import {
  ensureBlueprintDirectory,
  readWorkspaceBlueprint,
  writeWorkspaceBlueprint,
} from "./blueprint-io.js";
import {
  type CanvasDirective,
  registerCanvasSession,
  unregisterCanvasSession,
} from "./director-bridge.js";
import { listGitDiffRefs, readGitProjectFiles } from "./git-diff.js";
import { analyzeGitOverlays } from "./git-overlays.js";
import { writeWorkspaceBoundaries } from "./policy-io.js";
import { projectPaths } from "./read-selection.js";
import {
  loadRecentWorkspaces,
  readWorkspaceProject,
  resolveInitialWorkspace,
  resolveWorkspaceTarget,
  saveRecentWorkspace,
  type WorkspaceEntry,
  workspaceIncludesJs,
} from "./workspaces.js";

export interface CanvasStartOptions {
  readonly args?: readonly string[];
  readonly port?: number;
  readonly autoOpen?: boolean;
}

export function startCanvas(options: CanvasStartOptions = {}) {
  const rawArgs = options.args ? [...options.args] : process.argv.slice(2);
  let targetArg = rawArgs[0];
  let configArg = rawArgs[1];
  if (rawArgs[0] === "--blueprint") {
    const dir = rawArgs[1] ?? ".";
    ensureBlueprintDirectory(dir);
    targetArg = dir;
    configArg = undefined;
  }
  let activeWorkspace: WorkspaceEntry = resolveInitialWorkspace(targetArg, configArg);
  let recentWorkspaces: WorkspaceEntry[] = [
    activeWorkspace,
    ...loadRecentWorkspaces().filter(
      (w) => w.rootDir.toLowerCase() !== activeWorkspace.rootDir.toLowerCase(),
    ),
  ].slice(0, 10);
  let project = new PolyglotProject(activeWorkspace.name, activeWorkspace.config, {
    allowEmpty: true,
  });
  const bundledAssets = new URL("./assets/canvas/", import.meta.url);
  const assets = existsSync(fileURLToPath(bundledAssets))
    ? bundledAssets
    : new URL("../../canvas/", import.meta.url);
  const bundledAir = new URL("./assets/air/", import.meta.url);
  const air = existsSync(fileURLToPath(bundledAir))
    ? bundledAir
    : new URL("../../../packages/air/dist/", import.meta.url);
  const imports = JSON.stringify({ imports: { "@codemap/air": "/air/index.js" } });
  const importHash = createHash("sha256").update(imports).digest("base64");
  const explicitPort = options.port !== undefined || process.env["CODEMAP_PORT"] !== undefined;
  const initialPort = options.port ?? Number(process.env["CODEMAP_PORT"] ?? 4173);
  const shouldAutoOpen =
    (options.autoOpen ?? process.env["CODEMAP_OPEN"] === "1") && !process.env["CI"];
  const host = "127.0.0.1";
  let current:
    | {
        rootDir: string;
        stamp: string;
        revision: string;
        json: string;
        diagnostics?: string;
        features?: string;
        seams?: string;
        seamReport?: ReturnType<typeof analyzeRuntimeSeams>;
        capabilities?: string;
        capabilityList?: ReturnType<typeof discoverProductCapabilities>;
        capabilityMaps: Map<string, string>;
        featureEvolutions: Map<string, string>;
        fileLogics: Map<string, string>;
        diffRefs?: string;
        gitOverlays?: string;
        diffs: Map<string, string>;
        sources: Map<string, string>;
        sourceByPath: Map<string, string>;
        analysis: ReturnType<PolyglotProject["analyze"]>;
      }
    | undefined;

  // Event-driven filesystem watcher avoids rescanning hundreds/thousands of files on idle polls.
  let watcher: FSWatcher | undefined;
  let watchActive = false;
  let watchDirty = true;
  let lastScanAt = 0;
  const watchFallbackIntervalMs = 30_000;
  const ignoredWatchSegment =
    /(?:^|[\\/])(?:\.git|node_modules|dist|build|coverage|release|output|target|__pycache__)(?:$|[\\/])/;

  function attachWatcher(rootDir: string) {
    watcher?.close();
    watcher = undefined;
    watchActive = false;
    watchDirty = true;
    try {
      watcher = watch(rootDir, { recursive: true }, (_event, filename) => {
        if (typeof filename === "string" && ignoredWatchSegment.test(filename)) return;
        watchDirty = true;
      });
      watcher.on("error", () => {
        watchActive = false;
        watchDirty = true;
      });
      watchActive = true;
    } catch {
      watchActive = false;
      watchDirty = true;
    }
  }
  attachWatcher(activeWorkspace.rootDir);

  function refresh(force: boolean) {
    const now = Date.now();
    if (
      !force &&
      watchActive &&
      !watchDirty &&
      current?.rootDir === activeWorkspace.rootDir &&
      current.analysis.index.modules.length > 50 &&
      now - lastScanAt < watchFallbackIntervalMs
    ) {
      return current;
    }
    const paths = projectPaths(
      activeWorkspace.rootDir,
      workspaceIncludesJs(activeWorkspace),
      true,
    ).sort();
    const hash = createHash("sha256").update(activeWorkspace.rootDir);
    for (const path of paths) {
      const stat = lstatSync(join(activeWorkspace.rootDir, path));
      hash.update(JSON.stringify([path, stat.size, stat.mtimeMs, stat.ctimeMs]));
    }
    const stamp = hash.digest("hex");
    lastScanAt = now;
    watchDirty = false;
    if (!force && current?.rootDir === activeWorkspace.rootDir && current.stamp === stamp) {
      return current;
    }
    const { files, config } = readWorkspaceProject(activeWorkspace);
    project = new PolyglotProject(activeWorkspace.name, config, { allowEmpty: true });
    const analysis = project.analyze(files);
    const { index } = analysis;
    const sources = new Map<string, string>();
    const sourceByPath = new Map<string, string>();
    for (const module of index.modules) {
      const text = files.get(module.path);
      if (text === undefined) throw new Error("Index and capture disagree.");
      sources.set(module.id, text);
      sourceByPath.set(module.path, text);
    }
    current = {
      rootDir: activeWorkspace.rootDir,
      stamp,
      revision: index.revision,
      json: JSON.stringify(index),
      capabilityMaps: new Map(),
      featureEvolutions: new Map(),
      fileLogics: new Map(),
      diffs: new Map(),
      sources,
      sourceByPath,
      analysis,
    };
    return current;
  }

  function readJsonBody(req: IncomingMessage, maxBytes = 4096): Promise<unknown> {
    return new Promise((resolveBody, rejectBody) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          rejectBody(new AnalysisInputError("Request body exceeds 4 KiB."));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        try {
          resolveBody(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          rejectBody(new AnalysisInputError("Expected a valid JSON object."));
        }
      });
      req.on("error", rejectBody);
    });
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res);
  });
  const sseClients = new Set<ServerResponse>();
  let latestDirective: CanvasDirective | undefined;

  function normalizedWorkspaceRoot(dir: string): string {
    return resolve(dir).replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  }

  function syncCanvasSessionRegistration(prevRootDir: string, nextRootDir: string) {
    const addr = server.address();
    if (!addr || typeof addr === "string") return;
    if (normalizedWorkspaceRoot(prevRootDir) !== normalizedWorkspaceRoot(nextRootDir)) {
      unregisterCanvasSession(prevRootDir);
    }
    registerCanvasSession(nextRootDir, `http://${host}:${addr.port}/`, addr.port);
  }

  function switchWorkspaceQuick(nextWs: WorkspaceEntry) {
    const prevWs = activeWorkspace;
    if (
      normalizedWorkspaceRoot(prevWs.rootDir) === normalizedWorkspaceRoot(nextWs.rootDir) &&
      prevWs.config === nextWs.config
    ) {
      return false;
    }
    activeWorkspace = nextWs;
    current = undefined;
    attachWatcher(nextWs.rootDir);
    saveRecentWorkspace(prevWs);
    recentWorkspaces = saveRecentWorkspace(nextWs);
    syncCanvasSessionRegistration(prevWs.rootDir, nextWs.rootDir);
    return true;
  }

  function broadcastDirective(directive: CanvasDirective) {
    latestDirective = directive;
    const payload = `event: directive\ndata: ${JSON.stringify(directive)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  const sseKeepAlive = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.write(": ping\n\n");
      } catch {
        sseClients.delete(client);
      }
    }
  }, 25_000);
  sseKeepAlive.unref();

  async function handleRequest(req: IncomingMessage, res: ServerResponse) {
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
    const isAllowedPost =
      req.method === "POST" &&
      (req.url === "/workspaces/open" ||
        req.url === "/workspaces/new-blueprint" ||
        req.url === "/blueprint" ||
        req.url === "/policy" ||
        req.url === "/agent/directive");
    if (
      !address ||
      typeof address === "string" ||
      req.headers.host !== `${host}:${address.port}` ||
      (req.method !== "GET" && !isAllowedPost)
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
      // Server-Sent Events (EventSource cannot send custom headers, so enforce same-origin fetch metadata).
      if (path === "/agent/events" && req.method === "GET") {
        if (req.headers["sec-fetch-site"] !== "same-origin") return send(403, "Forbidden");
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Content-Type-Options": "nosniff",
        });
        res.write("event: ready\ndata: {}\n\n");
        // Only replay an in-memory directive pushed in the last 15s (never hijack reloads with stale disk directives).
        if (latestDirective) {
          const ageMs = Date.now() - Date.parse(latestDirective.issuedAt);
          if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 15_000) {
            res.write(`event: directive\ndata: ${JSON.stringify(latestDirective)}\n\n`);
          }
        }
        sseClients.add(res);
        req.on("close", () => {
          sseClients.delete(res);
        });
        return;
      }
      // Local MCP server -> live canvas director push (loopback host + x-codemap header).
      if (path === "/agent/directive" && req.method === "POST") {
        if (req.headers["x-codemap"] !== "canvas") return send(403, "Forbidden");
        const payload = await readJsonBody(req, 512 * 1024);
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          return send(400, "Expected a valid CanvasDirective JSON object.");
        }
        const rec = payload as Record<string, unknown>;
        if (
          rec["kind"] !== "workspace" &&
          rec["kind"] !== "focus" &&
          rec["kind"] !== "tour" &&
          rec["kind"] !== "feature-story"
        ) {
          return send(400, "Expected directive kind workspace, focus, tour, or feature-story.");
        }
        let workspaceSwitched = false;
        const directiveRoot = typeof rec["rootDir"] === "string" ? rec["rootDir"].trim() : "";
        const directiveConfig =
          typeof rec["config"] === "string" ? rec["config"].trim() : undefined;
        if (
          directiveRoot &&
          normalizedWorkspaceRoot(directiveRoot) !==
            normalizedWorkspaceRoot(activeWorkspace.rootDir)
        ) {
          const nextWs = resolveWorkspaceTarget(directiveRoot, directiveConfig);
          workspaceSwitched = switchWorkspaceQuick(nextWs);
        }
        broadcastDirective(payload as CanvasDirective);
        return send(
          200,
          JSON.stringify({ delivered: true, clients: sseClients.size, workspaceSwitched }),
          "application/json",
        );
      }
      // A foreign site cannot send this non-simple header without a successful CORS preflight.
      if (req.headers["x-codemap"] !== "canvas" || req.headers["sec-fetch-site"] !== "same-origin")
        return send(403, "Forbidden");
      if (path === "/workspaces") {
        return send(
          200,
          JSON.stringify({
            active: activeWorkspace,
            recent: recentWorkspaces,
            frameworks: current?.analysis.frameworks ?? [],
          }),
          "application/json",
        );
      }
      if (path === "/workspaces/open" && req.method === "POST") {
        const payload = await readJsonBody(req);
        if (
          !payload ||
          typeof payload !== "object" ||
          Array.isArray(payload) ||
          typeof (payload as Record<string, unknown>)["target"] !== "string"
        ) {
          return send(400, "Expected { target: string }.");
        }
        const nextWs = resolveWorkspaceTarget(
          String((payload as Record<string, unknown>)["target"]),
        );
        const prevWs = activeWorkspace;
        const prevCurrent = current;
        let refreshed: NonNullable<typeof current>;
        try {
          activeWorkspace = nextWs;
          current = undefined;
          attachWatcher(nextWs.rootDir);
          refreshed = refresh(true);
          saveRecentWorkspace(prevWs);
          recentWorkspaces = saveRecentWorkspace(nextWs);
          syncCanvasSessionRegistration(prevWs.rootDir, nextWs.rootDir);
        } catch (err) {
          activeWorkspace = prevWs;
          current = prevCurrent;
          attachWatcher(prevWs.rootDir);
          throw err;
        }
        return send(
          200,
          JSON.stringify({
            active: activeWorkspace,
            recent: recentWorkspaces,
            frameworks: refreshed.analysis.frameworks,
          }),
          "application/json",
        );
      }
      if (path === "/workspaces/new-blueprint" && req.method === "POST") {
        const payload = await readJsonBody(req, 16 * 1024);
        if (
          !payload ||
          typeof payload !== "object" ||
          Array.isArray(payload) ||
          typeof (payload as Record<string, unknown>)["target"] !== "string"
        ) {
          return send(400, "Expected { target: string, title?: string, template?: string }.");
        }
        const rec = payload as Record<string, unknown>;
        const templateRaw = rec["template"];
        const template: BlueprintTemplateId =
          templateRaw === "fullstack" || templateRaw === "cli-engine" ? templateRaw : "blank";
        const title = typeof rec["title"] === "string" ? rec["title"] : undefined;
        const ensured = ensureBlueprintDirectory(String(rec["target"]), title, template);
        const nextWs = resolveWorkspaceTarget(ensured.rootDir);
        const prevWs = activeWorkspace;
        const prevCurrent = current;
        let refreshed: NonNullable<typeof current>;
        try {
          activeWorkspace = nextWs;
          current = undefined;
          attachWatcher(nextWs.rootDir);
          refreshed = refresh(true);
          saveRecentWorkspace(prevWs);
          recentWorkspaces = saveRecentWorkspace(nextWs);
          syncCanvasSessionRegistration(prevWs.rootDir, nextWs.rootDir);
        } catch (err) {
          activeWorkspace = prevWs;
          current = prevCurrent;
          attachWatcher(prevWs.rootDir);
          throw err;
        }
        return send(
          200,
          JSON.stringify({
            active: activeWorkspace,
            recent: recentWorkspaces,
            frameworks: refreshed.analysis.frameworks,
            blueprint: ensured.blueprint,
          }),
          "application/json",
        );
      }
      if (path === "/blueprint" && req.method === "GET") {
        const snapshot = current ?? refresh(false);
        const loaded = readWorkspaceBlueprint(activeWorkspace.rootDir);
        const reconciliation = loaded.blueprint
          ? reconcileBlueprint(loaded.blueprint, snapshot.analysis.index)
          : null;
        return send(
          200,
          JSON.stringify({
            exists: loaded.exists,
            file: loaded.path,
            stamp: loaded.stamp,
            blueprint: loaded.blueprint,
            reconciliation,
          }),
          "application/json",
        );
      }
      if (path === "/blueprint" && req.method === "POST") {
        const payload = await readJsonBody(req, 256 * 1024);
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          return send(400, "Expected a JSON object containing a blueprint.");
        }
        const rec = payload as Record<string, unknown>;
        const candidate = "blueprint" in rec ? rec["blueprint"] : payload;
        const written = writeWorkspaceBlueprint(activeWorkspace.rootDir, candidate);
        const snapshot = current ?? refresh(false);
        const reconciliation = reconcileBlueprint(written.blueprint, snapshot.analysis.index);
        return send(
          200,
          JSON.stringify({
            exists: true,
            file: "codemap.blueprint.json",
            stamp: written.stamp,
            blueprint: written.blueprint,
            reconciliation,
          }),
          "application/json",
        );
      }
      if (path === "/policy" && req.method === "POST") {
        const payload = await readJsonBody(req, 64 * 1024);
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          return send(400, "Expected { boundaries: BoundaryRule[] }.");
        }
        const rec = payload as Record<string, unknown>;
        const written = writeWorkspaceBoundaries(activeWorkspace.rootDir, rec["boundaries"]);
        watchDirty = true;
        refresh(true);
        return send(
          200,
          JSON.stringify({
            saved: true,
            file: written.file,
            boundaries: written.boundaries,
          }),
          "application/json",
        );
      }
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
        path === "/diff" ||
        path === "/seams" ||
        path === "/capabilities" ||
        path === "/capability" ||
        path === "/git-overlays"
      ) {
        if (!current || current.revision !== url.searchParams.get("revision"))
          return send(409, "Revision changed. Refresh the map.");
        if (path === "/diagnostics") {
          current.diagnostics ??= JSON.stringify(current.analysis.diagnostics());
          return send(200, current.diagnostics, "application/json");
        }
        if (path === "/diff-refs") {
          current.diffRefs ??= JSON.stringify(listGitDiffRefs(activeWorkspace.rootDir));
          return send(200, current.diffRefs, "application/json");
        }
        if (path === "/diff") {
          const requestedBase = url.searchParams.get("base");
          const refsInfo = requestedBase ? undefined : listGitDiffRefs(activeWorkspace.rootDir);
          const baseRef = requestedBase || refsInfo?.defaultBase;
          if (!baseRef) {
            return send(422, "No git history available to compare against.");
          }
          const cached = current.diffs.get(baseRef);
          if (cached) return send(200, cached, "application/json");
          const snapshot = readGitProjectFiles(baseRef, activeWorkspace.rootDir);
          const baseProject = new PolyglotProject(
            activeWorkspace.name,
            current.analysis.index.config,
          );
          const baseIndex = baseProject.index(snapshot.files);
          const boundaries = current.analysis
            .diagnostics()
            .boundaries.map(({ from, to, level, reason }) => ({ from, to, level, reason }));
          const diff = diffArchitectures(
            baseIndex,
            current.analysis.index,
            snapshot.label,
            refsInfo?.dirty ? "Working tree" : "Current",
            boundaries,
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
          if (!moduleId && !entry && !query)
            return send(400, "Expected a module, entry, or query.");
          const cacheKey = `${moduleId ?? ""}\0${entry ?? ""}\0${query ?? ""}\0${title ?? ""}`;
          const cached = current.featureEvolutions.get(cacheKey);
          if (cached) return send(200, cached, "application/json");
          const evo = current.analysis.featureEvolution({
            ...(moduleId ? { moduleId } : {}),
            ...(entry ? { entry } : {}),
            ...(query ? { query } : {}),
            ...(title ? { title } : {}),
          });
          const payload = JSON.stringify(evo);
          if (current.featureEvolutions.size >= 64) current.featureEvolutions.clear();
          current.featureEvolutions.set(cacheKey, payload);
          return send(200, payload, "application/json");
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
        if (path === "/seams") {
          current.seamReport ??= analyzeRuntimeSeams(current.analysis.index, current.sourceByPath);
          current.seams ??= JSON.stringify(current.seamReport);
          return send(200, current.seams, "application/json");
        }
        if (path === "/capabilities") {
          current.seamReport ??= analyzeRuntimeSeams(current.analysis.index, current.sourceByPath);
          current.capabilityList ??= discoverProductCapabilities(
            current.analysis.index,
            current.analysis.intent(),
            current.seamReport,
          );
          current.capabilities ??= JSON.stringify(current.capabilityList);
          return send(200, current.capabilities, "application/json");
        }
        if (path === "/capability") {
          const capId = url.searchParams.get("id") ?? "";
          const query = url.searchParams.get("query") ?? "";
          const cacheKey = capId ? `id:${capId}` : `q:${query.trim().toLowerCase()}`;
          const cached = current.capabilityMaps.get(cacheKey);
          if (cached) return send(200, cached, "application/json");
          current.seamReport ??= analyzeRuntimeSeams(current.analysis.index, current.sourceByPath);
          const intent = current.analysis.intent();
          if (capId) {
            current.capabilityList ??= discoverProductCapabilities(
              current.analysis.index,
              intent,
              current.seamReport,
            );
            const hit = current.capabilityList.find((c) => c.id === capId);
            if (!hit) return send(404, "Capability not found.");
            const map = buildCapabilityMap(current.analysis.index, intent, current.seamReport, {
              id: hit.id,
              title: hit.title,
              summary: hit.summary,
              source: "discovered",
              moduleIds: hit.moduleIds,
              buildFromScratch: true,
            });
            const payload = JSON.stringify(map);
            if (current.capabilityMaps.size >= 64) current.capabilityMaps.clear();
            current.capabilityMaps.set(cacheKey, payload);
            return send(200, payload, "application/json");
          }
          if (!query.trim()) return send(400, "Expected capability id or query.");
          const map = buildCustomFeatureStory(current.analysis.index, intent, current.seamReport, {
            query,
            buildFromScratch: true,
          });
          const payload = JSON.stringify(map);
          if (current.capabilityMaps.size >= 64) current.capabilityMaps.clear();
          current.capabilityMaps.set(cacheKey, payload);
          return send(200, payload, "application/json");
        }
        if (path === "/git-overlays") {
          current.gitOverlays ??= JSON.stringify(
            analyzeGitOverlays(activeWorkspace.rootDir, current.analysis.index),
          );
          return send(200, current.gitOverlays, "application/json");
        }
        if (path === "/functions")
          return send(200, JSON.stringify(current.analysis.functions), "application/json");
        if (path === "/file-logic") {
          const id = url.searchParams.get("id") ?? "";
          if (!current.sources.has(id)) return send(404, "Module unavailable.");
          const cached = current.fileLogics.get(id);
          if (cached) return send(200, cached, "application/json");
          const payload = JSON.stringify(current.analysis.fileLogic(id));
          if (current.fileLogics.size >= 128) current.fileLogics.clear();
          current.fileLogics.set(id, payload);
          return send(200, payload, "application/json");
        }
        if (path === "/trace") {
          const entry = url.searchParams.get("entry");
          const direction = url.searchParams.get("direction");
          const criterion = url.searchParams.get("criterion");
          if (
            !entry ||
            (direction !== "forward" && direction !== "reverse" && direction !== "both")
          )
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
  }
  function openBrowser(targetUrl: string) {
    try {
      if (process.platform === "win32") {
        execFile("cmd.exe", ["/c", "start", "", targetUrl], { windowsHide: true }, () => {});
      } else if (process.platform === "darwin") {
        execFile("open", [targetUrl], () => {});
      } else {
        execFile("xdg-open", [targetUrl], () => {});
      }
    } catch {
      // Browser launch is best-effort; URL is always printed to stdout.
    }
  }

  let attempt = 0;
  const maxPortAttempts = 20;

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE" && !explicitPort && attempt < maxPortAttempts) {
      attempt += 1;
      server.listen(initialPort + attempt, host);
      return;
    }
    console.error(`CodeMap failed to start on ${host}:${initialPort + attempt}: ${err.message}`);
    process.exitCode = 1;
  });

  server.on("listening", () => {
    const address = server.address();
    if (address && typeof address !== "string") {
      const liveUrl = `http://${host}:${address.port}/`;
      registerCanvasSession(activeWorkspace.rootDir, liveUrl, address.port);
      console.log(`CodeMap at ${liveUrl}`);
      if (shouldAutoOpen) openBrowser(liveUrl);
    }
  });

  server.on("close", () => {
    clearInterval(sseKeepAlive);
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // Ignore already-closed SSE responses.
      }
    }
    sseClients.clear();
    watcher?.close();
    watcher = undefined;
  });

  function shutdown() {
    unregisterCanvasSession(activeWorkspace.rootDir);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  server.listen(initialPort, host);
  return server;
}

const isDirectEntry =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectEntry) {
  startCanvas();
}
