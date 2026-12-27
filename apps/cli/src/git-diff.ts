import { execFileSync } from "node:child_process";
import {
  AnalysisInputError,
  isJavaScriptSource,
  isProjectInput,
  isPythonManifest,
  isPythonSource,
  projectLimits,
} from "@codemap/typescript-analysis";

export interface GitCommitOption {
  readonly ref: string;
  readonly shortSha: string;
  readonly label: string;
  readonly subject: string;
}

export interface GitDiffRefs {
  readonly available: boolean;
  readonly dirty: boolean;
  readonly defaultBase: string | null;
  readonly refs: readonly GitCommitOption[];
}

const safeRefPattern = /^[A-Za-z0-9._/~^-]{1,80}$/;

export function validateGitRef(ref: string): string {
  const trimmed = ref.trim();
  if (
    !trimmed ||
    trimmed.startsWith("-") ||
    trimmed.includes("..") ||
    trimmed.includes("@{") ||
    !safeRefPattern.test(trimmed)
  ) {
    throw new AnalysisInputError(`Invalid git ref: ${ref}`);
  }
  return trimmed;
}

function runGit(args: readonly string[], cwd: string, input?: string): Buffer {
  return execFileSync("git", args, {
    cwd,
    ...(input !== undefined ? { input } : {}),
    timeout: 10000,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function isIncludedGitPath(path: string): boolean {
  if (!path || path.includes("\\") || path.startsWith("/") || path.startsWith(".")) return false;
  const segments = path.split("/");
  for (const seg of segments) {
    if (
      seg === "node_modules" ||
      seg === "dist" ||
      seg === ".git" ||
      seg === ".playwright-cli" ||
      seg === "coverage" ||
      seg === "__pycache__" ||
      seg === "venv"
    ) {
      return false;
    }
  }
  return (
    isProjectInput(path) ||
    isJavaScriptSource(path) ||
    isPythonSource(path) ||
    isPythonManifest(path)
  );
}

/**
 * Inspects local git metadata strictly read-only to offer recent commit/HEAD diff bases.
 */
export function listGitDiffRefs(cwd = process.cwd()): GitDiffRefs {
  try {
    runGit(["rev-parse", "--is-inside-work-tree"], cwd);
  } catch {
    return { available: false, dirty: false, defaultBase: null, refs: [] };
  }

  let dirty = false;
  try {
    const status = runGit(["status", "--porcelain"], cwd).toString("utf8").trim();
    dirty = status.length > 0;
  } catch {
    dirty = false;
  }

  const refs: GitCommitOption[] = [];
  try {
    const log = runGit(["log", "-n", "12", "--format=%H\t%h\t%s"], cwd).toString("utf8").trim();
    const lines = log ? log.split(/\r?\n/) : [];
    if (dirty && lines.length > 0) {
      refs.push({
        ref: "HEAD",
        shortSha: "HEAD",
        label: "Working tree vs HEAD (uncommitted)",
        subject: "Uncommitted local edits",
      });
    }
    lines.forEach((line, idx) => {
      const [sha = "", shortSha = "", ...rest] = line.split("\t");
      const subject = rest.join("\t").trim();
      if (!sha || !shortSha) return;
      // Skip HEAD itself if working tree is clean (diffing clean working tree vs HEAD is always empty).
      if (!dirty && idx === 0) return;
      const prefix = idx === 1 ? "Previous commit (HEAD~1)" : idx === 0 ? "HEAD" : `HEAD~${idx}`;
      refs.push({
        ref: sha,
        shortSha,
        label: `${prefix} · ${shortSha} — ${subject.slice(0, 56)}`,
        subject,
      });
    });
  } catch {
    // Repository has no commits yet.
  }

  const defaultBase = refs[0]?.ref ?? null;
  return { available: refs.length > 0, dirty, defaultBase, refs };
}

/**
 * Reads all TypeScript project input files at a given git ref strictly read-only
 * using a single `git ls-tree` + `git cat-file --batch` pass without touching the working tree.
 */
export function readGitProjectFiles(
  ref: string,
  cwd = process.cwd(),
): {
  readonly label: string;
  readonly files: Map<string, string>;
} {
  const safeRef = validateGitRef(ref);
  let shortSha: string;
  try {
    shortSha = runGit(["rev-parse", "--short", safeRef], cwd).toString("utf8").trim();
  } catch {
    throw new AnalysisInputError(`Git ref not found: ${safeRef}`);
  }

  let treeText: string;
  try {
    treeText = runGit(["ls-tree", "-r", "--name-only", safeRef], cwd).toString("utf8");
  } catch {
    throw new AnalysisInputError(`Unable to list files at git ref: ${safeRef}`);
  }

  const paths = treeText
    .split(/\r?\n/)
    .map((p) => p.trim())
    .filter((p) => isIncludedGitPath(p))
    .sort();

  if (paths.length > projectLimits.files) {
    throw new AnalysisInputError(`Git snapshot exceeds the ${projectLimits.files} file limit.`);
  }

  const files = new Map<string, string>();
  if (!paths.length) return { label: shortSha || safeRef, files };

  const batchInput = paths.map((p) => `${safeRef}:${p}\n`).join("");
  const raw = runGit(["cat-file", "--batch"], cwd, batchInput);

  let offset = 0;
  let totalBytes = 0;
  for (const filePath of paths) {
    const nl = raw.indexOf(0x0a, offset);
    if (nl < 0) break;
    const header = raw.subarray(offset, nl).toString("utf8").trim();
    offset = nl + 1;
    if (header.endsWith(" missing")) continue;
    const parts = header.split(" ");
    const size = Number(parts[2]);
    if (!Number.isInteger(size) || size < 0 || offset + size > raw.length) {
      throw new AnalysisInputError(`Corrupt git object reading ${filePath} at ${safeRef}.`);
    }
    totalBytes += size;
    if (totalBytes > projectLimits.bytes) {
      throw new AnalysisInputError("Git snapshot exceeds total source byte limit.");
    }
    const content = raw.subarray(offset, offset + size).toString("utf8");
    offset += size + 1; // skip trailing LF emitted by cat-file --batch
    files.set(filePath, content);
  }

  const label = safeRef === "HEAD" ? `HEAD (${shortSha})` : shortSha || safeRef;
  return { label, files };
}
