import { isUtf8 } from "node:buffer";
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
} from "node:fs";
import { join } from "node:path";
import {
  AnalysisInputError,
  isGoManifest,
  isGoSource,
  isJavaScriptSource,
  isProjectInput,
  isPythonManifest,
  isPythonSource,
  isRustManifest,
  isRustSource,
  maxSourceBytes,
  projectLimits,
  validateSelection,
} from "@codemap/typescript-analysis";

export function readSource(path: string, remaining: number, root = "."): Buffer {
  let current = "";
  for (const part of path.split("/")) {
    current = current ? `${current}/${part}` : part;
    const entry = lstatSync(join(root, current));
    if (entry.isSymbolicLink()) throw new AnalysisInputError(`Refusing symbolic link: ${current}`);
    if (current === path && !entry.isFile())
      throw new AnalysisInputError(`Expected a file: ${path}`);
  }

  const fd = openSync(join(root, path), "r");
  try {
    const before = fstatSync(fd);
    if (!before.isFile()) throw new AnalysisInputError(`Expected a file: ${path}`);
    if (before.size > remaining) throw new AnalysisInputError("Source byte budget exceeded.");
    // A growing file must not cause an unbounded read after the size check.
    const buffer = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (count === 0) break;
      offset += count;
    }
    const after = fstatSync(fd);
    if (offset !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
      throw new AnalysisInputError(`File changed while reading: ${path}`);
    }
    if (!isUtf8(buffer)) throw new AnalysisInputError(`Expected UTF-8: ${path}`);
    return buffer;
  } finally {
    closeSync(fd);
  }
}

export function readSelection(
  repository: string,
  paths: readonly string[],
): ReadonlyMap<string, string> {
  validateSelection(repository, paths);
  const files = new Map<string, string>();
  let remaining = maxSourceBytes;
  for (const path of paths) {
    const bytes = readSource(path, remaining);
    files.set(path, bytes.toString("utf8"));
    remaining -= bytes.length;
  }
  return files;
}

const excluded = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "out",
  "output",
  "release",
  "storybook-static",
  "__pycache__",
  "venv",
  "env",
  "site-packages",
  "target",
  "vendor",
]);

interface GitignoreRule {
  readonly negated: boolean;
  readonly dirOnly: boolean;
  readonly regex: RegExp;
}

function escapeRegexChar(ch: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(ch) ? `\\${ch}` : ch;
}

function globToRegex(pattern: string): RegExp {
  const anchored = pattern.startsWith("/");
  const clean = anchored ? pattern.slice(1) : pattern;
  const hasSlash = clean.includes("/");
  let src = "";
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i] ?? "";
    if (ch === "*" && clean[i + 1] === "*") {
      if (clean[i + 2] === "/") {
        src += "(?:.*/)?";
        i += 2;
      } else {
        src += ".*";
        i += 1;
      }
    } else if (ch === "*") {
      src += "[^/]*";
    } else if (ch === "?") {
      src += "[^/]";
    } else {
      src += escapeRegexChar(ch);
    }
  }
  const prefix = anchored || hasSlash ? "^" : "(?:^|/)";
  return new RegExp(`${prefix}${src}(?:/.*)?$`);
}

function loadGitignoreRules(root: string): readonly GitignoreRule[] {
  const ignorePath = join(root, ".gitignore");
  if (!existsSync(ignorePath)) return [];
  try {
    const stat = lstatSync(ignorePath);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 64 * 1024) return [];
    const lines = readFileSync(ignorePath, "utf8").split(/\r?\n/);
    const rules: GitignoreRule[] = [];
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const negated = trimmed.startsWith("!");
      let body = negated ? trimmed.slice(1).trim() : trimmed;
      if (!body) continue;
      const dirOnly = body.endsWith("/");
      if (dirOnly) body = body.slice(0, -1);
      if (!body) continue;
      rules.push({ negated, dirOnly, regex: globToRegex(body) });
    }
    return rules;
  } catch {
    return [];
  }
}

function isGitignored(
  rules: readonly GitignoreRule[],
  relPath: string,
  isDirectory: boolean,
): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDirectory) {
      // Directory rules also ignore descendants via (?:/.*)?$, only skip exact file match
      if (!relPath.includes("/") && rule.regex.test(relPath)) continue;
    }
    if (rule.regex.test(relPath)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

export function projectPaths(root = ".", includeJs = false, includePolyglot = false): string[] {
  const paths: string[] = [];
  const gitignoreRules = loadGitignoreRules(root);
  let entries = 0;
  function walk(directory: string, depth: number) {
    if (depth > 64) throw new AnalysisInputError("Project directory nesting exceeds 64 levels.");
    for (const item of readdirSync(join(root, directory), { withFileTypes: true })) {
      if (++entries > 100_000) throw new AnalysisInputError("Project traversal limit exceeded.");
      if (item.name.startsWith(".") || excluded.has(item.name)) continue;
      const path = directory ? `${directory}/${item.name}` : item.name;
      if (gitignoreRules.length > 0 && isGitignored(gitignoreRules, path, item.isDirectory())) {
        continue;
      }
      if (item.isSymbolicLink())
        throw new AnalysisInputError(
          "Project contains a symbolic link outside ignored directories.",
        );
      if (item.isDirectory()) {
        walk(path, depth + 1);
      } else if (
        isProjectInput(path) ||
        (includeJs && isJavaScriptSource(path)) ||
        (includePolyglot &&
          (isPythonSource(path) ||
            isPythonManifest(path) ||
            isGoSource(path) ||
            isGoManifest(path) ||
            isRustSource(path) ||
            isRustManifest(path)))
      ) {
        if (paths.length >= projectLimits.files)
          throw new AnalysisInputError("Project file limit exceeded.");
        paths.push(path);
      }
    }
  }
  walk("", 0);
  return paths;
}

export function readProject(paths = projectPaths(), root = "."): ReadonlyMap<string, string> {
  const files = new Map<string, string>();
  let remaining = projectLimits.bytes;
  for (const path of paths) {
    const bytes = readSource(path, remaining, root);
    remaining -= bytes.length;
    files.set(path, bytes.toString("utf8"));
  }
  return files;
}
