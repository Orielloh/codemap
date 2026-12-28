import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { AnalysisInputError } from "@codemap/typescript-analysis";

const START_MARKER = "# >>> codemap pre-push >>>";
const END_MARKER = "# <<< codemap pre-push <<<";

export interface GitHookStatus {
  readonly gitFound: boolean;
  readonly hookPath: string | null;
  readonly installed: boolean;
  readonly hasPolicy: boolean;
  readonly hasBlueprint: boolean;
}

function resolveGitHooksDir(rootDir: string): string | null {
  const gitEntry = join(rootDir, ".git");
  if (!existsSync(gitEntry)) return null;
  const stat = lstatSync(gitEntry);
  if (stat.isDirectory()) {
    return join(gitEntry, "hooks");
  }
  if (stat.isFile()) {
    // Support git worktrees / submodules where `.git` contains `gitdir: <path>`
    const content = readFileSync(gitEntry, "utf8").trim();
    const match = content.match(/^gitdir:\s*(.+)$/i);
    if (match?.[1]) {
      return join(resolve(rootDir, match[1].trim()), "hooks");
    }
  }
  return null;
}

function hookSnippet(): string {
  return [
    START_MARKER,
    "# Managed by CodeMap — enforces local boundary guardrails and blueprint verification before push.",
    "if command -v codemap >/dev/null 2>&1; then",
    '  CODEMAP_CMD="codemap"',
    "elif command -v codemap-dev >/dev/null 2>&1; then",
    '  CODEMAP_CMD="codemap-dev"',
    'elif [ -f "apps/cli/dist/cli.js" ]; then',
    '  CODEMAP_CMD="node apps/cli/dist/cli.js"',
    "else",
    '  CODEMAP_CMD="npx --no-install codemap-dev"',
    "fi",
    'if [ -f "codemap.json" ]; then',
    '  echo "[CodeMap] Checking architectural guardrails (codemap.json)..."',
    "  $CODEMAP_CMD check >/dev/null || {",
    '    echo "[CodeMap] Blocked push: boundary guardrail violation detected. Run \\"codemap check\\" for details."',
    "    exit 1",
    "  }",
    "fi",
    'if [ -f "codemap.blueprint.json" ]; then',
    '  echo "[CodeMap] Verifying architecture blueprint (codemap.blueprint.json)..."',
    "  $CODEMAP_CMD verify-blueprint >/dev/null || {",
    '    echo "[CodeMap] Blocked push: blueprint guardrail violation detected. Run \\"codemap verify-blueprint\\" for details."',
    "    exit 1",
    "  }",
    "fi",
    END_MARKER,
  ].join("\n");
}

function stripManagedBlock(text: string): string {
  const start = text.indexOf(START_MARKER);
  const end = text.indexOf(END_MARKER);
  if (start === -1 || end === -1 || end < start) return text;
  const before = text.slice(0, start).replace(/\s+$/, "");
  const after = text.slice(end + END_MARKER.length).replace(/^\s+/, "");
  if (!before && !after) return "";
  if (!after) return `${before}\n`;
  if (!before) return `${after}\n`;
  return `${before}\n\n${after}\n`;
}

export function gitHookStatus(rootDir: string): GitHookStatus {
  const hooksDir = resolveGitHooksDir(rootDir);
  const hasPolicy = existsSync(join(rootDir, "codemap.json"));
  const hasBlueprint = existsSync(join(rootDir, "codemap.blueprint.json"));
  if (!hooksDir) {
    return { gitFound: false, hookPath: null, installed: false, hasPolicy, hasBlueprint };
  }
  const hookPath = join(hooksDir, "pre-push");
  const installed =
    existsSync(hookPath) &&
    lstatSync(hookPath).isFile() &&
    readFileSync(hookPath, "utf8").includes(START_MARKER);
  return { gitFound: true, hookPath, installed, hasPolicy, hasBlueprint };
}

export function installGitHook(rootDir: string): {
  readonly hookPath: string;
  readonly updated: boolean;
} {
  const hooksDir = resolveGitHooksDir(rootDir);
  if (!hooksDir) {
    throw new AnalysisInputError("No .git repository found in this directory.");
  }
  mkdirSync(hooksDir, { recursive: true });
  const hookPath = join(hooksDir, "pre-push");
  let existing = "";
  let updated = false;
  if (existsSync(hookPath)) {
    const stat = lstatSync(hookPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new AnalysisInputError("Existing .git/hooks/pre-push is not a regular file.");
    }
    existing = readFileSync(hookPath, "utf8");
    if (existing.includes(START_MARKER)) {
      existing = stripManagedBlock(existing);
      updated = true;
    }
  }
  const base = existing.trim() ? existing.trimEnd() : "#!/bin/sh";
  const next = `${base}\n\n${hookSnippet()}\n`;
  writeFileSync(hookPath, next, "utf8");
  try {
    chmodSync(hookPath, 0o755);
  } catch {
    // chmod may be a no-op on Windows filesystems.
  }
  return { hookPath, updated };
}

export function uninstallGitHook(rootDir: string): {
  readonly hookPath: string;
  readonly removed: boolean;
} {
  const hooksDir = resolveGitHooksDir(rootDir);
  if (!hooksDir) {
    throw new AnalysisInputError("No .git repository found in this directory.");
  }
  const hookPath = join(hooksDir, "pre-push");
  if (!existsSync(hookPath)) return { hookPath, removed: false };
  const text = readFileSync(hookPath, "utf8");
  if (!text.includes(START_MARKER)) return { hookPath, removed: false };
  const remaining = stripManagedBlock(text).trim();
  if (!remaining || remaining === "#!/bin/sh" || remaining === "#!/usr/bin/env sh") {
    unlinkSync(hookPath);
  } else {
    writeFileSync(hookPath, `${remaining}\n`, "utf8");
  }
  return { hookPath, removed: true };
}
