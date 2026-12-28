import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AnalysisInputError, type BoundaryRule } from "@codemap/typescript-analysis";

export const POLICY_FILENAME = "codemap.json";
const MAX_POLICY_BYTES = 64 * 1024;
const MAX_BOUNDARIES = 32;

function normalizeScopePath(raw: string): string {
  const cleaned = raw
    .trim()
    .replaceAll("\\", "/")
    .replace(/\/+/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+|\/+$/g, "");
  return cleaned;
}

function isSafePolicyPath(value: string): boolean {
  if (!value || value.includes("*") || value.includes("\0") || /^[A-Za-z]:/.test(value)) {
    return false;
  }
  const parts = value.split("/");
  return parts.every((p) => p.length > 0 && p !== "." && p !== "..");
}

function validateBoundaries(raw: unknown): BoundaryRule[] {
  if (!Array.isArray(raw)) {
    throw new AnalysisInputError("Expected boundaries to be an array.");
  }
  if (raw.length > MAX_BOUNDARIES) {
    throw new AnalysisInputError(`codemap.json supports at most ${MAX_BOUNDARIES} boundary rules.`);
  }
  const result: BoundaryRule[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new AnalysisInputError(`Boundary rule at index ${i} must be an object.`);
    }
    const rec = item as Record<string, unknown>;
    const from = typeof rec["from"] === "string" ? normalizeScopePath(rec["from"]) : "";
    const to = typeof rec["to"] === "string" ? normalizeScopePath(rec["to"]) : "";
    const level = rec["level"];
    const reason =
      typeof rec["reason"] === "string" && rec["reason"].trim()
        ? rec["reason"].trim().slice(0, 300)
        : `${from} must not import ${to}.`;

    if (!isSafePolicyPath(from)) {
      throw new AnalysisInputError(`Boundary rule #${i + 1} has invalid source path "${from}".`);
    }
    if (!isSafePolicyPath(to)) {
      throw new AnalysisInputError(`Boundary rule #${i + 1} has invalid target path "${to}".`);
    }
    if (from === to) {
      throw new AnalysisInputError(
        `Boundary rule #${i + 1} source and target cannot be identical.`,
      );
    }
    if (level !== "required" && level !== "advisory") {
      throw new AnalysisInputError(
        `Boundary rule #${i + 1} level must be "required" or "advisory".`,
      );
    }
    const key = JSON.stringify([from, to]);
    if (seen.has(key)) {
      throw new AnalysisInputError(`Duplicate boundary rule for ${from} -> ${to}.`);
    }
    seen.add(key);
    result.push({ from, to, level, reason });
  }
  return result;
}

/**
 * Safely writes boundary guardrails to `<rootDir>/codemap.json` while preserving
 * any existing `workflows` and `roles` declarations in that file.
 */
export function writeWorkspaceBoundaries(
  rootDir: string,
  rawBoundaries: unknown,
): { readonly boundaries: readonly BoundaryRule[]; readonly file: string } {
  const boundaries = validateBoundaries(rawBoundaries);
  const filePath = join(rootDir, POLICY_FILENAME);
  let preservedWorkflows: unknown;
  let preservedRoles: unknown;

  if (existsSync(filePath)) {
    const stat = lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new AnalysisInputError(`${POLICY_FILENAME} must be a regular file.`);
    }
    if (stat.size <= MAX_POLICY_BYTES) {
      try {
        const existing = JSON.parse(
          readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""),
        ) as Record<string, unknown>;
        if (existing && typeof existing === "object" && !Array.isArray(existing)) {
          if (Array.isArray(existing["workflows"]) && existing["workflows"].length > 0) {
            preservedWorkflows = existing["workflows"];
          }
          if (Array.isArray(existing["roles"]) && existing["roles"].length > 0) {
            preservedRoles = existing["roles"];
          }
        }
      } catch {
        // Overwrite malformed JSON cleanly with valid version 1 policy.
      }
    }
  }

  const nextDoc: Record<string, unknown> = {
    version: 1,
    boundaries,
    ...(preservedWorkflows !== undefined ? { workflows: preservedWorkflows } : {}),
    ...(preservedRoles !== undefined ? { roles: preservedRoles } : {}),
  };
  const text = `${JSON.stringify(nextDoc, null, 2)}\n`;
  if (Buffer.byteLength(text, "utf8") > MAX_POLICY_BYTES) {
    throw new AnalysisInputError(`${POLICY_FILENAME} exceeds 64 KiB limit.`);
  }
  writeFileSync(filePath, text, "utf8");
  return { boundaries, file: POLICY_FILENAME };
}
