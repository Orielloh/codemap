#!/usr/bin/env node
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { PolyglotProject } from "@codemap/typescript-analysis";
import { createMcpHandler } from "./mcp-tools.js";
import { projectPaths, readProject } from "./read-selection.js";

const maxMessageBytes = 256 * 1024;
const [repository = "codemap", config] = process.argv.slice(2);
const project = new PolyglotProject(repository, config, { allowEmpty: true });

let cached:
  | {
      stamp: string;
      files: ReadonlyMap<string, string>;
      analysis: ReturnType<PolyglotProject["analyze"]>;
      diagnostics?: ReturnType<ReturnType<PolyglotProject["analyze"]>["diagnostics"]>;
    }
  | undefined;

function load() {
  const paths = projectPaths(".", true, true).sort();
  const hash = createHash("sha256");
  for (const path of paths) {
    const stat = lstatSync(path);
    hash.update(JSON.stringify([path, stat.size, stat.mtimeMs, stat.ctimeMs]));
  }
  const stamp = hash.digest("hex");
  if (!cached || cached.stamp !== stamp) {
    const files = readProject(paths);
    cached = { stamp, files, analysis: project.analyze(files) };
  }
  const entry = cached;
  return {
    analysis: entry.analysis,
    sources: entry.files,
    diagnostics() {
      entry.diagnostics ??= entry.analysis.diagnostics();
      return entry.diagnostics;
    },
  };
}

const handleMessage = createMcpHandler(load, { rootDir: process.cwd() });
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
