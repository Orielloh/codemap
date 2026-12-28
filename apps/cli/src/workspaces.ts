import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { AnalysisInputError } from "@codemap/typescript-analysis";
import { projectPaths, readProject } from "./read-selection.js";

export interface WorkspaceEntry {
  readonly rootDir: string;
  readonly name: string;
  readonly source: "local" | "github";
  readonly displayTarget: string;
  readonly config?: string;
}

const githubSegment = /^[A-Za-z0-9._-]{1,100}$/;

export function parseGitHubUrl(raw: string): {
  readonly owner: string;
  readonly repo: string;
  readonly cloneUrl: string;
  readonly displayTarget: string;
} | null {
  const trimmed = raw.trim();
  if (!/^https:\/\/github\.com\//i.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname.toLowerCase() !== "github.com" ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new AnalysisInputError(
      "GitHub URL must be a plain https://github.com/owner/repo address without credentials or query parameters.",
    );
  }
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length !== 2) {
    throw new AnalysisInputError(
      "Expected a GitHub repository URL like https://github.com/owner/repo.",
    );
  }
  const owner = parts[0] ?? "";
  const repo = (parts[1] ?? "").replace(/\.git$/i, "");
  if (
    !githubSegment.test(owner) ||
    !githubSegment.test(repo) ||
    owner.startsWith("-") ||
    repo.startsWith("-") ||
    owner.includes("..") ||
    repo.includes("..")
  ) {
    throw new AnalysisInputError("Invalid GitHub owner or repository name.");
  }
  return {
    owner,
    repo,
    cloneUrl: `https://github.com/${owner}/${repo}.git`,
    displayTarget: `github.com/${owner}/${repo}`,
  };
}

export function sanitizeRepoName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[^a-zA-Z0-9]+/, "")
    .slice(0, 120);
  return cleaned || "repository";
}

function codemapHomeDir() {
  return join(homedir(), ".codemap");
}

function recentFilePath() {
  return join(codemapHomeDir(), "recent-workspaces.json");
}

export function loadRecentWorkspaces(): WorkspaceEntry[] {
  try {
    const text = readFileSync(recentFilePath(), "utf8");
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return [];
    const items: WorkspaceEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      if (
        typeof rec["rootDir"] === "string" &&
        typeof rec["name"] === "string" &&
        (rec["source"] === "local" || rec["source"] === "github") &&
        typeof rec["displayTarget"] === "string" &&
        existsSync(rec["rootDir"])
      ) {
        items.push({
          rootDir: rec["rootDir"],
          name: rec["name"],
          source: rec["source"],
          displayTarget: rec["displayTarget"],
        });
      }
    }
    return items.slice(0, 10);
  } catch {
    return [];
  }
}

export function saveRecentWorkspace(entry: WorkspaceEntry): WorkspaceEntry[] {
  const existing = loadRecentWorkspaces().filter(
    (w) => w.rootDir.toLowerCase() !== entry.rootDir.toLowerCase(),
  );
  const next = [entry, ...existing].slice(0, 10);
  try {
    mkdirSync(codemapHomeDir(), { recursive: true });
    writeFileSync(recentFilePath(), JSON.stringify(next, null, 2), "utf8");
  } catch {
    // Ignore persistence errors if home directory is read-only.
  }
  return next;
}

/**
 * Resolves a local folder path OR a public https://github.com/owner/repo URL
 * into an isolated, ready-to-index local workspace directory.
 */
export function resolveWorkspaceTarget(target: string, config?: string): WorkspaceEntry {
  const trimmed = target.trim();
  if (!trimmed) throw new AnalysisInputError("Provide a local directory path or GitHub URL.");

  const gh = parseGitHubUrl(trimmed);
  if (gh) {
    const cacheRoot = join(codemapHomeDir(), "repos");
    mkdirSync(cacheRoot, { recursive: true });
    const dest = join(cacheRoot, `${gh.owner}__${gh.repo}`);
    if (!existsSync(dest)) {
      try {
        execFileSync(
          "git",
          [
            "clone",
            "--depth",
            "1",
            "--single-branch",
            "-c",
            "core.hooksPath=/dev/null",
            gh.cloneUrl,
            dest,
          ],
          { timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message.slice(0, 200) : "Git clone failed.";
        throw new AnalysisInputError(`Could not clone ${gh.displayTarget}: ${msg}`);
      }
    }
    return {
      rootDir: dest,
      name: sanitizeRepoName(gh.repo),
      source: "github",
      displayTarget: gh.displayTarget,
      ...(config ? { config } : {}),
    };
  }

  const resolved = resolve(trimmed);
  let stats: ReturnType<typeof statSync>;
  try {
    stats = statSync(resolved);
  } catch {
    throw new AnalysisInputError(`Directory not found: ${trimmed}`);
  }
  if (!stats.isDirectory()) {
    throw new AnalysisInputError(`Expected a directory path: ${trimmed}`);
  }
  // If launching on a monorepo subfolder whose tsconfig.json extends/references parent configs (`..`),
  // mount the enclosing monorepo root with config pinned to the subfolder's tsconfig.json so TS5083 never occurs.
  if (!config) {
    const localTsconfig = join(resolved, "tsconfig.json");
    if (existsSync(localTsconfig)) {
      try {
        const raw = readFileSync(localTsconfig, "utf8");
        if (/"(?:extends|path)"\s*:\s*"\.\.\//.test(raw)) {
          let cursor = dirname(resolved);
          for (let depth = 0; depth < 6; depth++) {
            const hasWorkspaceRoot =
              existsSync(join(cursor, "pnpm-workspace.yaml")) ||
              existsSync(join(cursor, "tsconfig.base.json")) ||
              existsSync(join(cursor, "turbo.json")) ||
              existsSync(join(cursor, "nx.json"));
            if (hasWorkspaceRoot) {
              const relCfg = relative(cursor, localTsconfig).replaceAll("\\", "/");
              return {
                rootDir: cursor,
                name: sanitizeRepoName(basename(resolved)),
                source: "local",
                displayTarget: resolved,
                config: relCfg,
              };
            }
            const next = dirname(cursor);
            if (next === cursor) break;
            cursor = next;
          }
        }
      } catch {
        // Fall through to standard directory open
      }
    }
  }
  return {
    rootDir: resolved,
    name: sanitizeRepoName(basename(resolved)),
    source: "local",
    displayTarget: resolved,
    ...(config ? { config } : {}),
  };
}

/**
 * Resolves CLI startup arguments cleanly while staying 100% backward compatible with
 * `canvas.js <repo-name> [tsconfig.json]` AND supporting `canvas.js /path/to/repo` or GitHub URLs.
 */
export function resolveInitialWorkspace(arg1?: string, arg2?: string): WorkspaceEntry {
  if (!arg1) {
    const cwd = process.cwd();
    return {
      rootDir: cwd,
      name: sanitizeRepoName(basename(cwd)),
      source: "local",
      displayTarget: cwd,
      ...(arg2 ? { config: arg2 } : {}),
    };
  }
  if (/^https:\/\/github\.com\//i.test(arg1.trim())) {
    return resolveWorkspaceTarget(arg1, arg2);
  }
  // If arg1 looks like a path or is an existing directory on disk, open that directory!
  const looksLikePath = arg1.includes("/") || arg1.includes("\\") || arg1 === "." || arg1 === "..";
  if (looksLikePath || (existsSync(arg1) && statSync(arg1).isDirectory())) {
    return resolveWorkspaceTarget(arg1, arg2);
  }
  // Backward-compatible repository label for current working directory.
  const cwd = process.cwd();
  return {
    rootDir: cwd,
    name: arg1,
    source: "local",
    displayTarget: cwd,
    ...(arg2 ? { config: arg2 } : {}),
  };
}

const virtualTsConfig = JSON.stringify(
  {
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "Bundler",
      jsx: "preserve",
      allowJs: true,
      checkJs: false,
      noEmit: true,
    },
    include: [
      "**/*.ts",
      "**/*.tsx",
      "**/*.mts",
      "**/*.cts",
      "**/*.js",
      "**/*.jsx",
      "**/*.mjs",
      "**/*.cjs",
    ],
  },
  null,
  2,
);

/**
 * Reads all project files from a workspace root, synthesizing an in-memory virtual
 * tsconfig.json ONLY when the repository has JS/TS sources and no tsconfig.json.
 */
export function workspaceIncludesJs(workspace: WorkspaceEntry): boolean {
  if (existsSync(join(workspace.rootDir, "pnpm-workspace.yaml"))) return true;
  if (workspace.config) {
    const cfgPath = join(workspace.rootDir, workspace.config);
    if (!existsSync(cfgPath)) return false;
    try {
      return /"allowJs"\s*:\s*true/i.test(readFileSync(cfgPath, "utf8"));
    } catch {
      return false;
    }
  }
  const tsconfigPath = join(workspace.rootDir, "tsconfig.json");
  if (!existsSync(tsconfigPath)) return true;
  try {
    return /"allowJs"\s*:\s*true/i.test(readFileSync(tsconfigPath, "utf8"));
  } catch {
    return false;
  }
}

export function readWorkspaceProject(workspace: WorkspaceEntry): {
  readonly paths: string[];
  readonly files: Map<string, string>;
  readonly config: string;
} {
  const includeJs = workspaceIncludesJs(workspace);
  const paths = projectPaths(workspace.rootDir, includeJs, true).sort();
  const files = new Map(readProject(paths, workspace.rootDir));
  const explicitConfig = workspace.config;
  if (explicitConfig) {
    return { paths, files, config: explicitConfig };
  }
  if (files.has("tsconfig.json")) {
    return { paths, files, config: "tsconfig.json" };
  }
  if (files.has("jsconfig.json")) {
    try {
      const raw = files.get("jsconfig.json") ?? "{}";
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as Record<string, unknown>;
      const opts =
        parsed["compilerOptions"] && typeof parsed["compilerOptions"] === "object"
          ? (parsed["compilerOptions"] as Record<string, unknown>)
          : {};
      const merged = {
        ...parsed,
        compilerOptions: {
          target: "ESNext",
          module: "ESNext",
          moduleResolution: "Bundler",
          jsx: "preserve",
          ...opts,
          allowJs: true,
          noEmit: true,
        },
      };
      files.set("jsconfig.json", JSON.stringify(merged));
      return { paths, files, config: "jsconfig.json" };
    } catch {
      // Fall through to virtual tsconfig.json
    }
  }
  const hasJsTsCode = paths.some((p) => /\.(?:[cm]?[jt]s|[jt]sx)$/.test(p));
  if (hasJsTsCode) {
    files.set("tsconfig.json", virtualTsConfig);
    return { paths, files, config: "tsconfig.json" };
  }
  return {
    paths,
    files,
    config: files.has("pyproject.toml")
      ? "pyproject.toml"
      : files.has("requirements.txt")
        ? "requirements.txt"
        : files.has("go.mod")
          ? "go.mod"
          : files.has("Cargo.toml")
            ? "Cargo.toml"
            : "tsconfig.json",
  };
}
