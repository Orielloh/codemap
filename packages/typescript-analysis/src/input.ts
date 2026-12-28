import { posix } from "node:path";

export class AnalysisInputError extends Error {}

export const maxSourceBytes = 4 * 1024 * 1024;
const maxFiles = 256;

export function isPortableSegment(segment: string): boolean {
  return (
    /^[a-zA-Z0-9_.@ -]+$/.test(segment) &&
    !segment.endsWith(".") &&
    !segment.endsWith(" ") &&
    !/^(con|prn|aux|nul|com[0-9]|lpt[0-9]) *(\.|$)/i.test(segment)
  );
}

export function validateRepository(repository: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(repository)) {
    throw new AnalysisInputError(
      "Expected a repository identifier of 1–128 letters, digits, dots, underscores or hyphens, starting with a letter or digit.",
    );
  }
}

export const projectLimits = { files: 10_000, bytes: 64 * 1024 * 1024 } as const;

export function isTypeScriptSource(path: string): boolean {
  return /\.(?:[cm]?ts|tsx)$/.test(path);
}

export function isJavaScriptSource(path: string): boolean {
  return /\.(?:[cm]?js|jsx)$/.test(path) && !/\.min\.[cm]?js$/i.test(path);
}

export function isPythonSource(path: string): boolean {
  return /\.py$/i.test(path);
}

export function isPythonManifest(path: string): boolean {
  const base = posix.basename(path).toLowerCase();
  return (
    base === "pyproject.toml" ||
    base === "requirements.txt" ||
    /^requirements[-_.].+\.txt$/.test(base) ||
    base === "pytest.ini" ||
    base === "setup.py" ||
    base === "setup.cfg" ||
    base === "pipfile" ||
    base === "manage.py"
  );
}

export function isGoSource(path: string): boolean {
  return /\.go$/i.test(path);
}

export function isGoManifest(path: string): boolean {
  return posix.basename(path).toLowerCase() === "go.mod";
}

export function isRustSource(path: string): boolean {
  return /\.rs$/i.test(path);
}

export function isRustManifest(path: string): boolean {
  return posix.basename(path).toLowerCase() === "cargo.toml";
}

export function isProjectConfig(path: string): boolean {
  return /^(?:[tj]sconfig(?:\.[\w.-]+)?|[\w.-]+\.tsconfig)\.json$/.test(posix.basename(path));
}

export function isProjectInput(path: string): boolean {
  return (
    path === "codemap.json" ||
    path === "pnpm-workspace.yaml" ||
    isTypeScriptSource(path) ||
    isProjectConfig(path) ||
    posix.basename(path) === "package.json"
  );
}

export function isRelativePath(path: string): boolean {
  return (
    !/[\\:\0]/.test(path) &&
    path
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== ".." && part !== "node_modules")
  );
}

export function validateSelection(repository: string, paths: readonly string[]): void {
  validateRepository(repository);
  if (paths.length === 0 || paths.length > maxFiles) {
    throw new AnalysisInputError(`Select between 1 and ${maxFiles} files.`);
  }
  const seen = new Set<string>();
  for (const path of paths) {
    if (
      path.length > 240 ||
      !/\.tsx?$/.test(path) ||
      path.endsWith(".d.ts") ||
      !path.split("/").every(isPortableSegment)
    ) {
      throw new AnalysisInputError(
        "Expected portable relative .ts or .tsx paths with forward slashes and no traversal or declaration files.",
      );
    }
    const key = path.toLowerCase();
    if (seen.has(key)) throw new AnalysisInputError(`Duplicate or case-ambiguous path: ${path}`);
    seen.add(key);
  }
}
