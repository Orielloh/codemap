import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  AnalysisInputError,
  isPortableSegment,
  projectLimits,
  TypeScriptProject,
} from "@codemap/typescript-analysis";
import { projectPaths, readProject, readSource } from "./read-selection.js";

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new AnalysisInputError(message);
}

export const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export function stagingRoot() {
  const root = realpathSync(tmpdir());
  const location = relative(realpathSync(process.cwd()), root);
  check(
    isAbsolute(location) || location === ".." || location.startsWith(`..${sep}`),
    "Use a temporary directory outside the checkout.",
  );
  return root;
}

export function portable(path: string) {
  check(
    path.split("/").every((part) => isPortableSegment(part) && !part.startsWith(".")),
    "Expected a portable relative path without traversal or hidden segments.",
  );
}

export function copyInputs(root: string, files: ReadonlyMap<string, string>) {
  for (const [path, text] of files) {
    portable(path);
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text, { flag: "wx", mode: 0o600 });
  }
}

function directory(path: string) {
  const entry = lstatSync(path);
  check(entry.isDirectory() && !entry.isSymbolicLink(), "Unsafe transaction directory.");
}

export function captureCopy(root: string) {
  directory(root);
  return readProject(projectPaths(root), root);
}

function replace(root: string, path: string, expected: string, value: string) {
  portable(path);
  const destination = join(root, path);
  const current = readSource(path, projectLimits.bytes, root).toString("utf8");
  check(digest(current) === expected, `Conflicting change in ${path}.`);
  if (current === value) return;
  const temp = join(dirname(destination), `.codemap-${randomUUID()}`);
  writeFileSync(temp, value, { flag: "wx", mode: 0o600 });
  renameSync(temp, destination);
}

export function isolate(
  files: ReadonlyMap<string, string>,
  changes: ReadonlyMap<string, string>,
  repository: string,
  config: string,
  revision: string,
  approval: string,
) {
  const originals = new Map<string, string>();
  const edits: { path: string; before: string; after: string }[] = [];
  for (const [path, next] of changes) {
    const previous = files.get(path);
    check(previous !== undefined, "Missing baseline source.");
    originals.set(path, previous);
    edits.push({ path, before: digest(previous), after: digest(next) });
  }
  const root = mkdtempSync(join(stagingRoot(), "codemap-work-"));
  const id = basename(root);
  const source = join(root, "source");
  const backup = join(root, "original");
  const journal = JSON.stringify({
    schemaVersion: 1,
    id,
    checkout: process.cwd(),
    repository,
    config,
    revision,
    approval,
    edits,
  });
  const receipt = digest(journal);
  try {
    copyInputs(source, files);
    copyInputs(backup, originals);
    writeFileSync(join(root, "recovery.json"), journal, { flag: "wx", mode: 0o600 });
  } catch (error) {
    // Only the unpublished directory created by this call can be discarded.
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  return {
    root,
    id,
    source,
    receipt,
    apply() {
      directory(root);
      directory(source);
      for (const edit of edits) {
        const next = changes.get(edit.path);
        check(
          next !== undefined && digest(next) === edit.after,
          "The reviewed changes were altered.",
        );
        replace(source, edit.path, edit.before, next);
      }
    },
  };
}

export function rollback(id: string, receipt: string) {
  check(/^codemap-work-[a-zA-Z0-9]{6}$/.test(id), "Invalid transaction identifier.");
  const root = join(stagingRoot(), id),
    source = join(root, "source"),
    backup = join(root, "original");
  for (const path of [root, source, backup]) directory(path);
  const text = readSource("recovery.json", 1024 * 1024, root).toString("utf8");
  check(digest(text) === receipt, "Recovery receipt mismatch.");
  const value: unknown = JSON.parse(text);
  check(
    value &&
      typeof value === "object" &&
      "schemaVersion" in value &&
      value.schemaVersion === 1 &&
      "id" in value &&
      value.id === id &&
      "checkout" in value &&
      value.checkout === process.cwd() &&
      "revision" in value &&
      typeof value.revision === "string" &&
      "repository" in value &&
      typeof value.repository === "string" &&
      "config" in value &&
      typeof value.config === "string" &&
      "edits" in value &&
      Array.isArray(value.edits) &&
      value.edits.length > 0 &&
      value.edits.length <= 200,
    "Invalid recovery record or wrong checkout.",
  );
  const project = new TypeScriptProject(value.repository, value.config);
  const restored = new Map(captureCopy(source));
  const pending = [];
  // Preflight the entire recovery before replacing anything. Accept an already restored file on retry.
  const edits: unknown[] = value.edits;
  for (const item of edits) {
    check(
      item &&
        typeof item === "object" &&
        "path" in item &&
        typeof item.path === "string" &&
        item.path.endsWith(".ts") &&
        "before" in item &&
        typeof item.before === "string" &&
        "after" in item &&
        typeof item.after === "string",
      "Invalid recovery operation.",
    );
    const { path, before, after } = item;
    portable(path);
    const previous = readSource(path, projectLimits.bytes, backup).toString("utf8");
    const current = restored.get(path);
    check(
      current !== undefined && digest(previous) === before,
      "Missing or changed recovery data.",
    );
    const actual = digest(current);
    check(
      actual === before || actual === after,
      `Recovery conflict in ${path}. Preserve the working copy for manual review.`,
    );
    pending.push({ path, actual, previous });
    restored.set(path, previous);
  }
  check(
    project.index(restored).revision === value.revision,
    "Recovery would overwrite a divergent snapshot.",
  );
  for (const { path, actual, previous } of pending) replace(source, path, actual, previous);
  const revision = new TypeScriptProject(value.repository, value.config).index(
    captureCopy(source),
  ).revision;
  check(revision === value.revision, "Restored revision could not be verified.");
  const result = { status: "rolled-back", id, revision, restoredAt: new Date().toISOString() };
  writeFileSync(join(root, `rollback-${randomUUID()}.json`), JSON.stringify(result, null, 2), {
    flag: "wx",
    mode: 0o600,
  });
  return result;
}
