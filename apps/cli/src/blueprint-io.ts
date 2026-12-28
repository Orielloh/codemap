import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  AnalysisInputError,
  type ArchitectureBlueprint,
  type BlueprintTemplateId,
  createStarterBlueprint,
  parseBlueprint,
} from "@codemap/typescript-analysis";

export const BLUEPRINT_FILENAME = "codemap.blueprint.json";
const MAX_BLUEPRINT_BYTES = 256 * 1024;

export interface LoadedBlueprint {
  readonly exists: boolean;
  readonly path: string;
  readonly stamp: string;
  readonly blueprint: ArchitectureBlueprint | null;
}

export function blueprintFilePath(rootDir: string): string {
  return join(rootDir, BLUEPRINT_FILENAME);
}

export function readWorkspaceBlueprint(rootDir: string): LoadedBlueprint {
  const filePath = blueprintFilePath(rootDir);
  if (!existsSync(filePath)) {
    return { exists: false, path: BLUEPRINT_FILENAME, stamp: "none", blueprint: null };
  }
  const stat = lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new AnalysisInputError(`${BLUEPRINT_FILENAME} must be a regular file.`);
  }
  if (stat.size > MAX_BLUEPRINT_BYTES) {
    throw new AnalysisInputError(`${BLUEPRINT_FILENAME} exceeds 256 KiB limit.`);
  }
  const rawText = readFileSync(filePath, "utf8");
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    throw new AnalysisInputError(`${BLUEPRINT_FILENAME} is not valid JSON.`);
  }
  const validated = parseBlueprint(parsedJson);
  if (!validated.ok) {
    throw new AnalysisInputError(`Invalid ${BLUEPRINT_FILENAME}: ${validated.error}`);
  }
  const stamp = createHash("sha256").update(rawText).digest("hex").slice(0, 16);
  return {
    exists: true,
    path: BLUEPRINT_FILENAME,
    stamp,
    blueprint: validated.blueprint,
  };
}

export function writeWorkspaceBlueprint(
  rootDir: string,
  candidate: unknown,
): { readonly blueprint: ArchitectureBlueprint; readonly stamp: string } {
  const validated = parseBlueprint(candidate);
  if (!validated.ok) {
    throw new AnalysisInputError(`Invalid blueprint: ${validated.error}`);
  }
  const withTimestamp: ArchitectureBlueprint = {
    ...validated.blueprint,
    updatedAt: new Date().toISOString(),
  };
  const serialized = `${JSON.stringify(withTimestamp, null, 2)}\n`;
  if (Buffer.byteLength(serialized, "utf8") > MAX_BLUEPRINT_BYTES) {
    throw new AnalysisInputError("Blueprint exceeds 256 KiB limit.");
  }
  const filePath = blueprintFilePath(rootDir);
  if (existsSync(filePath)) {
    const stat = lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new AnalysisInputError(`${BLUEPRINT_FILENAME} must be a regular file.`);
    }
  }
  writeFileSync(filePath, serialized, "utf8");
  const stamp = createHash("sha256").update(serialized).digest("hex").slice(0, 16);
  return { blueprint: withTimestamp, stamp };
}

export function ensureBlueprintDirectory(
  targetDir: string,
  title?: string,
  template: BlueprintTemplateId = "blank",
): { readonly rootDir: string; readonly blueprint: ArchitectureBlueprint } {
  const trimmed = targetDir.trim();
  if (!trimmed) {
    throw new AnalysisInputError("Provide a local folder path for the new architecture.");
  }
  if (/^https?:\/\//i.test(trimmed)) {
    throw new AnalysisInputError("Greenfield blueprints must use a local folder path.");
  }
  const resolved = resolve(trimmed);
  if (!existsSync(resolved)) {
    mkdirSync(resolved, { recursive: true });
  }
  const stat = lstatSync(resolved);
  if (!stat.isDirectory()) {
    throw new AnalysisInputError(`Expected a folder path: ${trimmed}`);
  }
  const existing = readWorkspaceBlueprint(resolved);
  if (existing.exists && existing.blueprint) {
    return { rootDir: resolved, blueprint: existing.blueprint };
  }
  const folderName = resolved.split(/[\\/]/).filter(Boolean).at(-1) ?? "New Architecture";
  const starter = createStarterBlueprint(title?.trim() || folderName, template);
  const written = writeWorkspaceBlueprint(resolved, starter);
  return { rootDir: resolved, blueprint: written.blueprint };
}
