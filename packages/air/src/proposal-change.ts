export interface Port {
  readonly kind: "port";
  readonly component: string;
  readonly name: string;
  readonly direction: "input" | "output";
  readonly channel: "request" | "event" | "stream";
  readonly contract: string;
}

export interface Connection {
  readonly kind: "connect";
  readonly output: number;
  readonly input: number;
  readonly replace: string | null;
}

export type Change =
  | Port
  | Connection
  | { readonly kind: "component"; readonly path: string }
  | { readonly kind: "disconnect"; readonly link: string };

export class ProposalError extends Error {}

export function requireDesign(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ProposalError(message);
}

export function fields(value: unknown, allowed?: readonly string[]): Record<string, unknown> {
  requireDesign(
    value && typeof value === "object" && !Array.isArray(value),
    "Expected a proposal object.",
  );
  if (allowed)
    requireDesign(
      Object.keys(value).every((key) => allowed.includes(key)),
      "Unexpected proposal field.",
    );
  return Object.fromEntries(Object.entries(value));
}

export function text(value: unknown, label: string, limit = 500) {
  requireDesign(
    typeof value === "string" &&
      value.length > 0 &&
      value.length <= limit &&
      value === value.trim() &&
      !/\p{Cc}/u.test(value),
    `Enter a valid ${label} (1–${limit} characters).`,
  );
  return value;
}

export function versionId(value: unknown) {
  requireDesign(
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0,
    "Invalid version number.",
  );
  return value;
}

// Decode into fresh records so callers and imported documents cannot mutate recorded operations.
export function readChange(value: unknown): Change {
  const {
    kind,
    path,
    component,
    name,
    direction,
    channel,
    contract,
    output,
    input,
    replace,
    link,
  } = fields(value);
  switch (kind) {
    case "component": {
      const location = text(path, "component path", 240);
      requireDesign(
        location
          .split("/")
          .every(
            (part) => /^[\w@.-]+$/.test(part) && !part.endsWith(".") && part !== "node_modules",
          ),
        "Use a relative component path without traversal, spaces or empty segments.",
      );
      return { kind, path: location };
    }
    case "port": {
      requireDesign(direction === "input" || direction === "output", "Choose an input or output.");
      requireDesign(
        channel === "request" || channel === "event" || channel === "stream",
        "Choose a request, event or stream.",
      );
      requireDesign(
        typeof contract === "string" && /^[A-Za-z][\w.-]{0,79}@[1-9]\d{0,5}$/.test(contract),
        "Give the payload a name and positive version, such as Document@1.",
      );
      return {
        kind,
        component: text(component, "component ID", 4096),
        name: text(name, "port name", 60),
        direction,
        channel,
        contract,
      };
    }
    case "connect":
      return {
        kind,
        output: versionId(output),
        input: versionId(input),
        replace: replace === null ? null : text(replace, "replacement ID", 8192),
      };
    case "disconnect":
      return { kind, link: text(link, "link ID", 8192) };
    default:
      throw new ProposalError("Unsupported proposal operation.");
  }
}
