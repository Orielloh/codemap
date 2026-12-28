#!/usr/bin/env node
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { PolyglotProject } from "@codemap/typescript-analysis";
import { findMostRecentCanvasSession } from "./director-bridge.js";
import { createMcpHandler } from "./mcp-tools.js";
import { projectPaths } from "./read-selection.js";
import {
  readWorkspaceProject,
  resolveInitialWorkspace,
  resolveWorkspaceTarget,
  type WorkspaceEntry,
} from "./workspaces.js";

const maxMessageBytes = 256 * 1024;
const [arg1, arg2] = process.argv.slice(2);
const envRoot = process.env["CODEMAP_ROOT"]?.trim();
const explicitTarget = arg1 ?? (envRoot || undefined);

let activeWorkspace: WorkspaceEntry = resolveInitialWorkspace(explicitTarget, arg2);
let workspacePinned = explicitTarget !== undefined;
let project = new PolyglotProject(activeWorkspace.name, activeWorkspace.config, {
  allowEmpty: true,
});

let cached:
  | {
      rootDir: string;
      stamp: string;
      files: ReadonlyMap<string, string>;
      analysis: ReturnType<PolyglotProject["analyze"]>;
      diagnostics?: ReturnType<ReturnType<PolyglotProject["analyze"]>["diagnostics"]>;
    }
  | undefined;

function switchWorkspace(target: string, config?: string): WorkspaceEntry {
  const next = resolveWorkspaceTarget(target, config);
  activeWorkspace = next;
  workspacePinned = true;
  project = new PolyglotProject(next.name, next.config, { allowEmpty: true });
  cached = undefined;
  return next;
}

function maybeAutoAttachLiveCanvas() {
  if (workspacePinned) return;
  // When launched from a global mcp_config.json (cwd = home dir / IDE dir with 0 code files),
  // automatically attach to the user's open CodeMap browser canvas workspace if one is running.
  try {
    const cwdPaths = projectPaths(activeWorkspace.rootDir, true, true);
    if (cwdPaths.length > 0) return;
  } catch {
    // Non-readable or oversized home directory: try attaching to an active Canvas session!
  }
  const session = findMostRecentCanvasSession();
  if (!session) return;
  try {
    const attached = resolveWorkspaceTarget(session.rootDir);
    if (attached.rootDir.toLowerCase() !== activeWorkspace.rootDir.toLowerCase()) {
      activeWorkspace = attached;
      project = new PolyglotProject(attached.name, attached.config, { allowEmpty: true });
      cached = undefined;
    }
  } catch {
    // Ignore stale/unreachable session directory.
  }
}

function load() {
  maybeAutoAttachLiveCanvas();
  const rootDir = activeWorkspace.rootDir;
  let paths: string[] = [];
  try {
    paths = projectPaths(rootDir, true, true).sort();
  } catch {
    paths = [];
  }
  const hash = createHash("sha256").update(rootDir);
  for (const path of paths) {
    const stat = lstatSync(join(rootDir, path));
    hash.update(JSON.stringify([path, stat.size, stat.mtimeMs, stat.ctimeMs]));
  }
  const stamp = hash.digest("hex");
  if (!cached || cached.rootDir !== rootDir || cached.stamp !== stamp) {
    const loaded =
      paths.length > 0
        ? readWorkspaceProject(activeWorkspace)
        : { files: new Map<string, string>(), config: activeWorkspace.config };
    if (loaded.config && loaded.config !== activeWorkspace.config) {
      project = new PolyglotProject(activeWorkspace.name, loaded.config, { allowEmpty: true });
    }
    cached = {
      rootDir,
      stamp,
      files: loaded.files,
      analysis: project.analyze(loaded.files),
    };
  }
  const entry = cached;
  return {
    analysis: entry.analysis,
    sources: entry.files,
    rootDir,
    diagnostics() {
      entry.diagnostics ??= entry.analysis.diagnostics();
      return entry.diagnostics;
    },
  };
}

const handleMessage = createMcpHandler(load, {
  rootDir: activeWorkspace.rootDir,
  getRootDir: () => activeWorkspace.rootDir,
  setWorkspace: switchWorkspace,
});
let pending = "";

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  pending += chunk;
  if (Buffer.byteLength(pending) > maxMessageBytes && !pending.includes("\n")) {
    process.stdout.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Message exceeds 256 KiB limit." } })}\n`,
    );
    pending = "";
    return;
  }
  let newline = pending.indexOf("\n");
  while (newline !== -1) {
    const line = pending.slice(0, newline).replace(/\r$/, "").trim();
    pending = pending.slice(newline + 1);
    if (line) {
      const response = handleMessage(line);
      if (response !== null) process.stdout.write(`${response}\n`);
    }
    newline = pending.indexOf("\n");
  }
});

process.stdin.on("end", () => {
  const line = pending.replace(/\r$/, "").trim();
  if (line) {
    const response = handleMessage(line);
    if (response !== null) process.stdout.write(`${response}\n`);
  }
});
