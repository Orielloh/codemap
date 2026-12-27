import type { DiagnosticPolicy } from "@codemap/air";
import { AnalysisInputError, isRelativePath } from "./input.js";

function reject(field: string): never {
  throw new AnalysisInputError(`Invalid codemap.json · ${field}`);
}
function fields(value: unknown, keys: string[], location: string): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    reject(location);
  return Object.fromEntries(Object.entries(value));
}
function label(value: unknown, location: string) {
  if (typeof value !== "string" || !value.trim() || value !== value.trim() || value.length > 300)
    reject(location);
  return value;
}
function path(value: unknown, location: string) {
  const text = label(value, location);
  if (!isRelativePath(text) || text.includes("*")) reject(location);
  return text;
}

export function readPolicy(text: string | undefined): DiagnosticPolicy {
  if (text === undefined) return { boundaries: [], workflows: [], roles: [] };
  if (text.length > 65536) reject("configuration exceeds 65536 characters");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (cause) {
    throw new AnalysisInputError("Invalid codemap.json · expected JSON", { cause });
  }
  const { version, boundaries, workflows, roles } = fields(
    parsed,
    ["version", "boundaries", "workflows", "roles"],
    "expected version, boundaries, workflows or roles",
  );
  if (version !== 1) reject("expected version 1");
  function rows(value: unknown, section: string, keys: string[]) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 32)
      reject(`${section} must be an array with at most 32 entries`);
    return value.map((item: unknown, i) => fields(item, keys, `${section}[${i}]`));
  }
  const seen = new Set<string>();
  function unique(key: string, location: string) {
    if (seen.has(key)) reject(`duplicate ${location}`);
    seen.add(key);
  }
  return {
    boundaries: rows(boundaries, "boundaries", ["from", "to", "level", "reason"]).map(
      ({ from, to, level, reason }, i) => {
        const location = `boundaries[${i}]`;
        if (level !== "required" && level !== "advisory") reject(location + ".level");
        const source = path(from, location + ".from"),
          target = path(to, location + ".to");
        unique(JSON.stringify([source, target]), location);
        return { from: source, to: target, level, reason: label(reason, location + ".reason") };
      },
    ),
    workflows: rows(workflows, "workflows", ["file", "symbol", "name"]).map(
      ({ file, symbol, name }, i) => {
        const location = `workflows[${i}]`;
        const title = label(name, location + ".name");
        unique("workflow/" + title, location);
        return {
          name: title,
          file: path(file, location + ".file"),
          symbol: label(symbol, location + ".symbol"),
        };
      },
    ),
    roles: rows(roles, "roles", ["file", "kind", "reason"]).map(({ file, kind, reason }, i) => {
      const location = `roles[${i}]`;
      if (kind !== "external" && kind !== "infrastructure" && kind !== "isolated")
        reject(location + ".kind");
      const target = path(file, location + ".file");
      unique("role/" + target, location);
      return { file: target, kind, reason: label(reason, location + ".reason") };
    }),
  };
}
