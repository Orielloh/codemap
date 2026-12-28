import {
  type ArchitectureBlueprint,
  type ArchitectureDiff,
  type BoundaryRule,
  buildFeatureEvolution,
  type DetectedFramework,
  type Diagnostics,
  type ProjectIndex,
  reconcileBlueprint,
} from "@codemap/air";
import type {
  BlueprintPayload,
  FeatureCatalog,
  GitDiffRefs,
  WorkspaceEntry,
  WorkspaceState,
} from "./data.js";

interface DemoManifestEntry {
  readonly id: string;
  readonly name: string;
  readonly displayTarget: string;
  readonly file: string;
  readonly frameworks: readonly DetectedFramework[];
}

interface DemoSnapshot {
  readonly id: string;
  readonly name: string;
  readonly displayTarget: string;
  readonly frameworks: readonly DetectedFramework[];
  readonly index: ProjectIndex;
  readonly sources: Readonly<Record<string, string>>;
  readonly logicFiles: Readonly<Record<string, string>>;
  readonly diagnostics: Diagnostics;
  readonly features: FeatureCatalog;
  readonly blueprint: ArchitectureBlueprint | null;
  readonly diff?: ArchitectureDiff;
}

export function isStaticDemo(): boolean {
  return (
    typeof document !== "undefined" &&
    document.querySelector('meta[name="codemap-demo"]')?.getAttribute("content") === "1"
  );
}

let manifestPromise: Promise<readonly DemoManifestEntry[]> | undefined;
let activeId: string | undefined;
const snapshotCache = new Map<string, DemoSnapshot>();
const sessionBlueprints = new Map<string, ArchitectureBlueprint>();
let sessionStamp = 1;

async function getManifest(): Promise<readonly DemoManifestEntry[]> {
  if (!manifestPromise) {
    manifestPromise = fetch("./snapshots/manifest.json").then(async (res) => {
      if (!res.ok) throw new Error("Demo manifest unavailable.");
      return (await res.json()) as DemoManifestEntry[];
    });
  }
  return manifestPromise;
}

async function getActiveSnapshot(): Promise<DemoSnapshot> {
  const manifest = await getManifest();
  const chosen = manifest.find((m) => m.id === activeId) ?? manifest[0];
  if (!chosen) throw new Error("No demo snapshots configured.");
  activeId = chosen.id;
  const cached = snapshotCache.get(chosen.id);
  if (cached) return cached;
  const res = await fetch(`./snapshots/${chosen.file}`);
  if (!res.ok) throw new Error(`Demo snapshot "${chosen.name}" unavailable.`);
  const snap = (await res.json()) as DemoSnapshot;
  snapshotCache.set(chosen.id, snap);
  return snap;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

async function buildWorkspaceState(): Promise<WorkspaceState> {
  const manifest = await getManifest();
  const snap = await getActiveSnapshot();
  const toEntry = (m: DemoManifestEntry): WorkspaceEntry => ({
    rootDir: m.id,
    name: m.name,
    source: "local",
    displayTarget: m.displayTarget,
  });
  const activeEntry = manifest.find((m) => m.id === snap.id) ?? manifest[0];
  if (!activeEntry) throw new Error("No active demo snapshot.");
  return {
    active: toEntry(activeEntry),
    recent: manifest.map(toEntry),
    frameworks: snap.frameworks,
  };
}

export async function demoRequest(path: string, params: Record<string, string>): Promise<Response> {
  if (path === "workspaces") {
    return jsonResponse(await buildWorkspaceState());
  }
  const snap = await getActiveSnapshot();

  if (path === "index") {
    if (params["revision"] && params["revision"] === snap.index.revision && !params["force"]) {
      return new Response("", { status: 204 });
    }
    return jsonResponse(snap.index);
  }
  if (path === "source") {
    const src = snap.sources[params["id"] ?? ""];
    return src === undefined ? textResponse("Module unavailable.", 404) : textResponse(src, 200);
  }
  if (path === "file-logic") {
    const file = snap.logicFiles[params["id"] ?? ""];
    if (!file) return textResponse("File logic unavailable.", 404);
    const res = await fetch(`./snapshots/${file}`);
    return res.ok ? res : textResponse("File logic unavailable.", 404);
  }
  if (path === "diagnostics") {
    return jsonResponse(snap.diagnostics);
  }
  if (path === "features") {
    return jsonResponse(snap.features);
  }
  if (path === "feature-evolution") {
    let moduleId = params["module"];
    let title = params["title"];
    if (!moduleId && params["query"]) {
      const q = params["query"].toLowerCase();
      const feat = snap.features.features.find(
        (f) => f.title.toLowerCase().includes(q) || f.filePath.toLowerCase().includes(q),
      );
      if (feat) {
        moduleId = feat.moduleId;
        title ??= feat.title;
      } else {
        const mod = snap.index.modules.find((m) => m.path.toLowerCase().includes(q));
        moduleId = mod?.id;
      }
    }
    if (!moduleId) return textResponse("Feature not found in demo snapshot.", 422);
    const evo = buildFeatureEvolution(snap.index, moduleId, snap.features.intent, title);
    return jsonResponse(evo);
  }
  if (path === "functions") {
    return jsonResponse([]);
  }
  if (path === "diff-refs") {
    const refs: GitDiffRefs = snap.diff
      ? {
          available: true,
          dirty: false,
          defaultBase: "demo-base",
          refs: [
            {
              ref: "demo-base",
              shortSha: "demo",
              label: snap.diff.baseLabel,
              subject: "Interactive architecture diff showcase",
            },
          ],
        }
      : { available: false, dirty: false, defaultBase: null, refs: [] };
    return jsonResponse(refs);
  }
  if (path === "diff") {
    if (snap.diff) return jsonResponse(snap.diff);
    return textResponse("Git diff requires local CLI mode (run npx codemap).", 422);
  }
  if (path === "blueprint") {
    const bp = sessionBlueprints.get(snap.id) ?? snap.blueprint;
    const payload: BlueprintPayload = {
      exists: bp !== null,
      file: "codemap.blueprint.json",
      stamp: `demo-${sessionStamp}`,
      blueprint: bp,
      reconciliation: bp ? reconcileBlueprint(bp, snap.index) : null,
    };
    return jsonResponse(payload);
  }
  return textResponse("Available in local CLI mode (run npx codemap).", 422);
}

export async function demoOpenWorkspace(target: string): Promise<WorkspaceState> {
  const manifest = await getManifest();
  const q = target.trim().toLowerCase();
  const hit = manifest.find(
    (m) =>
      m.id.toLowerCase() === q || m.name.toLowerCase() === q || m.displayTarget.toLowerCase() === q,
  );
  if (!hit) {
    throw new Error(
      "Static demo mode supports the bundled showcase repos. Run `npx codemap` locally to map any folder or GitHub URL.",
    );
  }
  activeId = hit.id;
  return buildWorkspaceState();
}

export async function demoSaveBlueprint(bp: ArchitectureBlueprint): Promise<BlueprintPayload> {
  const snap = await getActiveSnapshot();
  const next: ArchitectureBlueprint = { ...bp, updatedAt: new Date().toISOString() };
  sessionBlueprints.set(snap.id, next);
  sessionStamp += 1;
  return {
    exists: true,
    file: "codemap.blueprint.json (demo session)",
    stamp: `demo-${sessionStamp}`,
    blueprint: next,
    reconciliation: reconcileBlueprint(next, snap.index),
  };
}

export async function demoSavePolicyBoundaries(boundaries: readonly BoundaryRule[]): Promise<{
  readonly saved: boolean;
  readonly file: string;
  readonly boundaries: readonly BoundaryRule[];
}> {
  return {
    saved: true,
    file: "codemap.json (demo session — run npx codemap locally to persist to disk)",
    boundaries,
  };
}
