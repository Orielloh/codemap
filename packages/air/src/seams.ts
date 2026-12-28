import type { ProjectIndex } from "./project.js";

export type RuntimeSeamKind = "http" | "ipc" | "process" | "database";

export interface RuntimeEndpoint {
  readonly kind: RuntimeSeamKind;
  readonly role: "provider" | "consumer";
  readonly key: string;
  readonly label: string;
  readonly method?: string;
  readonly moduleId: string;
  readonly path: string;
  readonly line: number;
}

export interface RuntimeSeam {
  readonly id: string;
  readonly kind: RuntimeSeamKind;
  readonly key: string;
  readonly label: string;
  readonly fromModuleId: string;
  readonly fromPath: string;
  readonly toModuleId: string;
  readonly toPath: string;
  readonly crossLanguage: boolean;
  readonly evidence: string;
}

export interface SharedTableCoupling {
  readonly table: string;
  readonly definedInModuleId: string | null;
  readonly definedInPath: string | null;
  readonly moduleIds: readonly string[];
  readonly paths: readonly string[];
}

export interface RuntimeSeamReport {
  readonly repository: string;
  readonly revision: string;
  readonly evidence: "static-seam";
  readonly seams: readonly RuntimeSeam[];
  readonly endpoints: readonly RuntimeEndpoint[];
  readonly tables: readonly SharedTableCoupling[];
  readonly counts: {
    readonly totalSeams: number;
    readonly httpSeams: number;
    readonly ipcSeams: number;
    readonly processSeams: number;
    readonly databaseSeams: number;
    readonly crossLanguageSeams: number;
  };
}

function languageOf(path: string): string {
  if (/\.py$/i.test(path)) return "python";
  if (/\.go$/i.test(path)) return "go";
  if (/\.rs$/i.test(path)) return "rust";
  return "ts-js";
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * Normalizes HTTP route templates across Express (`:id`), FastAPI (`{id}`),
 * Flask (`<id>`), and JS template literals (`${id}`) into canonical `/seg/:param`.
 */
export function normalizeHttpRoute(raw: string): string | null {
  let cleaned = raw.trim();
  // Strip protocol + host prefix (e.g. `http://localhost:8000/agents/review` or `${API_URL}/api/...`)
  cleaned = cleaned.replace(/^https?:\/\/[^/]+/i, "");
  cleaned = cleaned.replace(/^\$\{[^}]+\}/, "");
  // Strip query string and hash
  const qIdx = cleaned.indexOf("?");
  if (qIdx >= 0) cleaned = cleaned.slice(0, qIdx);
  const hIdx = cleaned.indexOf("#");
  if (hIdx >= 0) cleaned = cleaned.slice(0, hIdx);
  if (!cleaned.startsWith("/")) return null;
  cleaned = cleaned.replace(/\/+/g, "/").replace(/\/+$/, "") || "/";
  // Ignore trivial root or static asset paths
  if (cleaned === "/" || /\.(?:png|jpg|jpeg|svg|ico|css|woff2?|map|html)$/i.test(cleaned)) {
    return null;
  }
  const segments = cleaned
    .split("/")
    .filter(Boolean)
    .map((seg) => {
      if (
        seg.startsWith(":") ||
        /^\$\{[^}]+\}$/.test(seg) ||
        /^\{[^}]+\}$/.test(seg) ||
        /^<[^>]+>$/.test(seg) ||
        /^\[[^\]]+\]$/.test(seg)
      ) {
        return ":param";
      }
      return seg.toLowerCase();
    });
  if (segments.length === 0) return null;
  return `/${segments.join("/")}`;
}

function nextJsApiRouteFromPath(path: string): string | null {
  // App Router: .../app/api/<segments>/route.ts  OR  Pages Router: .../pages/api/<segments>.ts
  const appMatch = /(?:^|\/)app\/(api\/.+)\/route\.[cm]?[jt]sx?$/i.exec(path);
  if (appMatch?.[1]) return normalizeHttpRoute(`/${appMatch[1]}`);
  const pagesMatch = /(?:^|\/)pages\/(api\/.+)\.[cm]?[jt]sx?$/i.exec(path);
  if (pagesMatch?.[1]) {
    const stem = pagesMatch[1].replace(/\/index$/i, "");
    return normalizeHttpRoute(`/${stem}`);
  }
  return null;
}

function suffixMatchRoutes(consumerRoute: string, providerRoute: string): boolean {
  if (consumerRoute === providerRoute) return true;
  // Handle mounted sub-routers where Express router declares `/review` and caller calls `/api/review`
  // Require at least 2 segments or an exact multi-segment suffix to avoid accidental single-word collisions.
  const cSegs = consumerRoute.split("/").filter(Boolean);
  const pSegs = providerRoute.split("/").filter(Boolean);
  if (pSegs.length >= 2 && cSegs.length > pSegs.length) {
    const tail = cSegs.slice(cSegs.length - pSegs.length).join("/");
    if (tail === pSegs.join("/")) return true;
  }
  if (cSegs.length >= 2 && pSegs.length > cSegs.length) {
    const tail = pSegs.slice(pSegs.length - cSegs.length).join("/");
    if (tail === cSegs.join("/")) return true;
  }
  return false;
}

/**
 * Deterministically extracts non-import runtime boundaries (HTTP routes, Electron IPC channels,
 * child-process/Worker spawns, and shared database table coupling) across all indexed modules.
 */
export function analyzeRuntimeSeams(
  index: ProjectIndex,
  sources: ReadonlyMap<string, string>,
): RuntimeSeamReport {
  const endpoints: RuntimeEndpoint[] = [];
  const byPath = new Map(index.modules.map((m) => [m.path, m]));
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const seenEndpoint = new Set<string>();

  const addEndpoint = (ep: RuntimeEndpoint) => {
    const sig = `${ep.kind}\0${ep.role}\0${ep.key}\0${ep.moduleId}`;
    if (seenEndpoint.has(sig)) return;
    seenEndpoint.add(sig);
    endpoints.push(ep);
  };

  // Track database tables: definitions + module references.
  const tableDefinitions = new Map<string, { moduleId: string; path: string }>();
  const tableUsers = new Map<string, Map<string, { path: string; line: number }>>();
  const workerSpawns: {
    fromModuleId: string;
    fromPath: string;
    specifier: string;
    line: number;
  }[] = [];

  for (const mod of index.modules) {
    const text = sources.get(mod.path);
    if (!text) continue;

    // 1. Next.js file-based API route provider
    const nextRoute = nextJsApiRouteFromPath(mod.path);
    if (nextRoute) {
      addEndpoint({
        kind: "http",
        role: "provider",
        key: nextRoute,
        label: `HTTP ${nextRoute}`,
        moduleId: mod.id,
        path: mod.path,
        line: 1,
      });
    }

    // 2. Express / Fastify / Hono / Koa route providers
    const jsRouteRe =
      /\b(?:app|router|server|fastify|api)\.(get|post|put|patch|delete|all)\s*\(\s*["'`]([^"'`]+)["'`]/gi;
    for (let m = jsRouteRe.exec(text); m !== null; m = jsRouteRe.exec(text)) {
      const route = normalizeHttpRoute(m[2] ?? "");
      if (!route) continue;
      addEndpoint({
        kind: "http",
        role: "provider",
        key: route,
        label: `${(m[1] ?? "ANY").toUpperCase()} ${route}`,
        method: (m[1] ?? "ANY").toUpperCase(),
        moduleId: mod.id,
        path: mod.path,
        line: lineNumberAt(text, m.index),
      });
    }

    // 3. Python FastAPI / Flask route providers (`@app.post("/agents/review")`, `@router.get(...)`)
    if (/\.py$/i.test(mod.path)) {
      // Detect optional APIRouter(prefix="/agents")
      const prefixMatch = /APIRouter\s*\([^)]*prefix\s*=\s*["']([^"']+)["']/.exec(text);
      const routerPrefix = prefixMatch?.[1]?.replace(/\/+$/, "") ?? "";
      const pyRouteRe =
        /@[A-Za-z_][A-Za-z0-9_]*\.(get|post|put|patch|delete|route)\s*\(\s*["']([^"']+)["']/gi;
      for (let m = pyRouteRe.exec(text); m !== null; m = pyRouteRe.exec(text)) {
        const rawRoute = m[2] ?? "";
        const combined =
          routerPrefix && !rawRoute.startsWith(routerPrefix)
            ? `${routerPrefix}${rawRoute.startsWith("/") ? rawRoute : `/${rawRoute}`}`
            : rawRoute;
        const route = normalizeHttpRoute(combined);
        if (!route) continue;
        addEndpoint({
          kind: "http",
          role: "provider",
          key: route,
          label: `${(m[1] ?? "ROUTE").toUpperCase()} ${route}`,
          method: (m[1] ?? "ROUTE").toUpperCase(),
          moduleId: mod.id,
          path: mod.path,
          line: lineNumberAt(text, m.index),
        });
      }
    }

    // 4. Go Gin/Echo/Chi/net-http & Rust Axum/Actix route providers
    if (/\.(?:go|rs)$/i.test(mod.path)) {
      const goRsRouteRe =
        /(?:\.(?:GET|POST|PUT|PATCH|DELETE|HandleFunc|Handle|route)\s*\(|#\[(?:get|post|put|patch|delete)\s*\()\s*["']([^"']+)["']/g;
      for (let m = goRsRouteRe.exec(text); m !== null; m = goRsRouteRe.exec(text)) {
        const route = normalizeHttpRoute(m[1] ?? "");
        if (!route) continue;
        addEndpoint({
          kind: "http",
          role: "provider",
          key: route,
          label: `HTTP ${route}`,
          moduleId: mod.id,
          path: mod.path,
          line: lineNumberAt(text, m.index),
        });
      }
    }

    // 5. HTTP Consumers: fetch(), axios/client/httpx/requests calls, and explicit `/api/...` or `/agents/...` URL strings
    const httpCallRe =
      /\b(?:fetch|axios(?:\.(?:get|post|put|patch|delete|request))?|apiClient(?:\.(?:get|post|put|patch|delete|request))?|httpClient(?:\.(?:get|post|put|patch|delete))?|httpx(?:\.(?:get|post|put|patch|delete))?|requests(?:\.(?:get|post|put|patch|delete))?|client(?:\.(?:get|post|put|patch|delete))?)\s*\(\s*["'`]([^"'`\n]+)["'`]/gi;
    for (let m = httpCallRe.exec(text); m !== null; m = httpCallRe.exec(text)) {
      const route = normalizeHttpRoute(m[1] ?? "");
      if (!route) continue;
      addEndpoint({
        kind: "http",
        role: "consumer",
        key: route,
        label: `Calls ${route}`,
        moduleId: mod.id,
        path: mod.path,
        line: lineNumberAt(text, m.index),
      });
    }

    // OpenAPI / generated client URL template properties (e.g. `url: "/api/reviews/${id}"` or `"/agents/compliance"`)
    const urlPropRe =
      /\b(?:url|endpoint|path)\s*:\s*["'`]([^"'`\n]*(?:\/api\/|\/agents\/|\/v\d+\/)[^"'`\n]*)["'`]/gi;
    for (let m = urlPropRe.exec(text); m !== null; m = urlPropRe.exec(text)) {
      const route = normalizeHttpRoute(m[1] ?? "");
      if (!route) continue;
      addEndpoint({
        kind: "http",
        role: "consumer",
        key: route,
        label: `Calls ${route}`,
        moduleId: mod.id,
        path: mod.path,
        line: lineNumberAt(text, m.index),
      });
    }

    // 6. Electron / Event IPC channels (`ipcMain.handle/on` <-> `ipcRenderer.invoke/send`)
    const ipcProviderRe = /\bipcMain\.(?:handle|on|once)\s*\(\s*["']([^"']+)["']/g;
    for (let m = ipcProviderRe.exec(text); m !== null; m = ipcProviderRe.exec(text)) {
      const ch = (m[1] ?? "").trim();
      if (!ch) continue;
      addEndpoint({
        kind: "ipc",
        role: "provider",
        key: ch,
        label: `IPC ${ch}`,
        moduleId: mod.id,
        path: mod.path,
        line: lineNumberAt(text, m.index),
      });
    }
    const ipcConsumerRe = /\bipcRenderer\.(?:invoke|send|sendSync)\s*\(\s*["']([^"']+)["']/g;
    for (let m = ipcConsumerRe.exec(text); m !== null; m = ipcConsumerRe.exec(text)) {
      const ch = (m[1] ?? "").trim();
      if (!ch) continue;
      addEndpoint({
        kind: "ipc",
        role: "consumer",
        key: ch,
        label: `IPC invoke ${ch}`,
        moduleId: mod.id,
        path: mod.path,
        line: lineNumberAt(text, m.index),
      });
    }

    // 7. Process / Worker spawns (`new Worker(...)`, `fork(...)`, `spawn("node", [...])`)
    const spawnRe =
      /(?:new\s+Worker\s*\(|(?:child_process\.)?fork\s*\()(?:\s*new\s+URL\s*\()?\s*["'`]([^"'`\n]+\.(?:[cm]?[jt]s|py))["'`]/g;
    for (let m = spawnRe.exec(text); m !== null; m = spawnRe.exec(text)) {
      const spec = (m[1] ?? "").trim();
      if (!spec) continue;
      workerSpawns.push({
        fromModuleId: mod.id,
        fromPath: mod.path,
        specifier: spec,
        line: lineNumberAt(text, m.index),
      });
    }

    // 8. Database table definitions (Drizzle pgTable/sqliteTable/mysqlTable, SQLAlchemy __tablename__)
    const drizzleDefRe =
      /\b(?:pgTable|sqliteTable|mysqlTable)\s*\(\s*["']([a-zA-Z_][a-zA-Z0-9_]*)["']/g;
    for (let m = drizzleDefRe.exec(text); m !== null; m = drizzleDefRe.exec(text)) {
      const tbl = (m[1] ?? "").toLowerCase();
      if (!tbl || tbl.length < 2) continue;
      if (!tableDefinitions.has(tbl)) {
        tableDefinitions.set(tbl, { moduleId: mod.id, path: mod.path });
      }
      const users = tableUsers.get(tbl) ?? new Map<string, { path: string; line: number }>();
      users.set(mod.id, { path: mod.path, line: lineNumberAt(text, m.index) });
      tableUsers.set(tbl, users);
    }
    const sqlaDefRe = /__tablename__\s*=\s*["']([a-zA-Z_][a-zA-Z0-9_]*)["']/g;
    for (let m = sqlaDefRe.exec(text); m !== null; m = sqlaDefRe.exec(text)) {
      const tbl = (m[1] ?? "").toLowerCase();
      if (!tbl || tbl.length < 2) continue;
      if (!tableDefinitions.has(tbl)) {
        tableDefinitions.set(tbl, { moduleId: mod.id, path: mod.path });
      }
      const users = tableUsers.get(tbl) ?? new Map<string, { path: string; line: number }>();
      users.set(mod.id, { path: mod.path, line: lineNumberAt(text, m.index) });
      tableUsers.set(tbl, users);
    }
  }

  // Second pass: detect SQL/ORM references to known defined tables across ALL modules (including cross-language SQL).
  if (tableDefinitions.size > 0) {
    const knownTables = [...tableDefinitions.keys()];
    for (const mod of index.modules) {
      const text = sources.get(mod.path);
      if (!text) continue;
      const lowerText = text.toLowerCase();
      for (const tbl of knownTables) {
        if (!lowerText.includes(tbl)) continue;
        // Match explicit SQL FROM/INTO/UPDATE/JOIN <table> or Drizzle `.from(<table>)` / `insert(<table>)`
        const sqlRefRe = new RegExp(
          `\\b(?:from|into|update|join|table)\\s+["'\`]?${tbl}["'\`]?\\b|\\.(?:from|insert|update|delete)\\s*\\(\\s*${tbl}\\b`,
          "i",
        );
        const match = sqlRefRe.exec(text);
        if (!match) continue;
        const users = tableUsers.get(tbl) ?? new Map<string, { path: string; line: number }>();
        if (!users.has(mod.id)) {
          users.set(mod.id, { path: mod.path, line: lineNumberAt(text, match.index) });
          tableUsers.set(tbl, users);
        }
      }
    }
  }

  // Build deduplicated seams from matched providers & consumers.
  const seams: RuntimeSeam[] = [];
  const seenSeams = new Set<string>();
  const pushSeam = (seam: RuntimeSeam) => {
    if (seam.fromModuleId === seam.toModuleId) return;
    const sig = `${seam.kind}\0${seam.key}\0${seam.fromModuleId}\0${seam.toModuleId}`;
    if (seenSeams.has(sig)) return;
    seenSeams.add(sig);
    seams.push(seam);
  };

  // Match HTTP consumers -> providers
  const httpProviders = endpoints.filter((e) => e.kind === "http" && e.role === "provider");
  const httpConsumers = endpoints.filter((e) => e.kind === "http" && e.role === "consumer");
  for (const consumer of httpConsumers) {
    for (const provider of httpProviders) {
      if (consumer.moduleId === provider.moduleId) continue;
      if (!suffixMatchRoutes(consumer.key, provider.key)) continue;
      pushSeam({
        id: `seam:http:${consumer.moduleId}->${provider.moduleId}:${provider.key}`,
        kind: "http",
        key: provider.key,
        label: `HTTP ${provider.key}`,
        fromModuleId: consumer.moduleId,
        fromPath: consumer.path,
        toModuleId: provider.moduleId,
        toPath: provider.path,
        crossLanguage: languageOf(consumer.path) !== languageOf(provider.path),
        evidence: `${consumer.path}:${consumer.line} calls ${consumer.key} → handled by ${provider.path}:${provider.line}`,
      });
    }
  }

  // Match IPC consumers -> providers
  const ipcProviders = endpoints.filter((e) => e.kind === "ipc" && e.role === "provider");
  const ipcConsumers = endpoints.filter((e) => e.kind === "ipc" && e.role === "consumer");
  for (const consumer of ipcConsumers) {
    for (const provider of ipcProviders) {
      if (consumer.key !== provider.key || consumer.moduleId === provider.moduleId) continue;
      pushSeam({
        id: `seam:ipc:${consumer.moduleId}->${provider.moduleId}:${provider.key}`,
        kind: "ipc",
        key: provider.key,
        label: `IPC ${provider.key}`,
        fromModuleId: consumer.moduleId,
        fromPath: consumer.path,
        toModuleId: provider.moduleId,
        toPath: provider.path,
        crossLanguage: languageOf(consumer.path) !== languageOf(provider.path),
        evidence: `${consumer.path}:${consumer.line} invokes IPC "${consumer.key}" → handled by ${provider.path}:${provider.line}`,
      });
    }
  }

  // Match Process / Worker spawns -> actual indexed modules
  for (const sp of workerSpawns) {
    const cleanLeaf = sp.specifier.replace(/^\.\/|^\.\.\//g, "").replace(/\.[cm]?js$/, "");
    const targetMod =
      byPath.get(sp.specifier.replace(/^\.\//, "")) ??
      index.modules.find(
        (m) =>
          m.id !== sp.fromModuleId &&
          (m.path.endsWith(`/${sp.specifier.replace(/^\.\//, "")}`) ||
            m.path.replace(/\.[cm]?[jt]s$/, "").endsWith(`/${cleanLeaf}`) ||
            m.path.replace(/\.[cm]?[jt]s$/, "") === cleanLeaf),
      );
    if (!targetMod) continue;
    pushSeam({
      id: `seam:process:${sp.fromModuleId}->${targetMod.id}`,
      kind: "process",
      key: targetMod.path,
      label: `Spawns ${targetMod.path.slice(targetMod.path.lastIndexOf("/") + 1)}`,
      fromModuleId: sp.fromModuleId,
      fromPath: sp.fromPath,
      toModuleId: targetMod.id,
      toPath: targetMod.path,
      crossLanguage: languageOf(sp.fromPath) !== languageOf(targetMod.path),
      evidence: `${sp.fromPath}:${sp.line} spawns process/worker "${sp.specifier}" → ${targetMod.path}`,
    });
  }

  // Match shared database table coupling across modules
  const tables: SharedTableCoupling[] = [];
  for (const [table, users] of [...tableUsers.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const def = tableDefinitions.get(table) ?? null;
    const ids = [...users.keys()].sort();
    const paths = ids.map((id) => byId.get(id)?.path ?? id);
    if (ids.length >= 2) {
      tables.push({
        table,
        definedInModuleId: def?.moduleId ?? null,
        definedInPath: def?.path ?? null,
        moduleIds: ids,
        paths,
      });
      // Emit database seams from every table consumer to the schema owner (or pairwise if cross-language).
      for (const id of ids) {
        if (def && id !== def.moduleId) {
          const fromMod = byId.get(id);
          if (!fromMod) continue;
          pushSeam({
            id: `seam:database:${id}->${def.moduleId}:${table}`,
            kind: "database",
            key: table,
            label: `Table "${table}"`,
            fromModuleId: id,
            fromPath: fromMod.path,
            toModuleId: def.moduleId,
            toPath: def.path,
            crossLanguage: languageOf(fromMod.path) !== languageOf(def.path),
            evidence: `${fromMod.path} queries shared table "${table}" defined in ${def.path}`,
          });
        }
      }
    }
  }

  seams.sort(
    (a, b) =>
      a.kind.localeCompare(b.kind) ||
      a.key.localeCompare(b.key) ||
      a.fromPath.localeCompare(b.fromPath),
  );

  return {
    repository: index.repository,
    revision: index.revision,
    evidence: "static-seam",
    seams,
    endpoints,
    tables,
    counts: {
      totalSeams: seams.length,
      httpSeams: seams.filter((s) => s.kind === "http").length,
      ipcSeams: seams.filter((s) => s.kind === "ipc").length,
      processSeams: seams.filter((s) => s.kind === "process").length,
      databaseSeams: seams.filter((s) => s.kind === "database").length,
      crossLanguageSeams: seams.filter((s) => s.crossLanguage).length,
    },
  };
}
