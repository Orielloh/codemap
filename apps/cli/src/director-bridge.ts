import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ProductCapabilityMap } from "@codemap/typescript-analysis";

export type DirectorView =
  "world" | "area" | "folder" | "module" | "logic" | "feature" | "diff" | "blueprint";

export interface DirectorStop {
  readonly view: DirectorView;
  readonly title: string;
  readonly narration: string;
  readonly target?: string;
  readonly groupKey?: string;
  readonly moduleId?: string;
  readonly symbolId?: string;
  readonly featureQuery?: string;
  readonly plainEnglish?: boolean;
}

export type CanvasDirective =
  | {
      readonly kind: "workspace";
      readonly seq: number;
      readonly issuedAt: string;
      readonly rootDir: string;
      readonly config?: string;
    }
  | {
      readonly kind: "focus";
      readonly seq: number;
      readonly issuedAt: string;
      readonly rootDir?: string;
      readonly stop: DirectorStop;
    }
  | {
      readonly kind: "tour";
      readonly seq: number;
      readonly issuedAt: string;
      readonly rootDir?: string;
      readonly title: string;
      readonly summary?: string;
      readonly steps: readonly DirectorStop[];
    }
  | {
      readonly kind: "feature-story";
      readonly seq: number;
      readonly issuedAt: string;
      readonly rootDir?: string;
      readonly story: ProductCapabilityMap;
    };

export interface CanvasSessionRecord {
  readonly url: string;
  readonly port: number;
  readonly pid: number;
  readonly rootDir: string;
  readonly startedAt: string;
}

function sessionsDir(): string {
  return join(homedir(), ".codemap", "sessions");
}

function normalizedRoot(rootDir: string): string {
  return resolve(rootDir).replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

function sessionKey(rootDir: string): string {
  return createHash("sha256").update(normalizedRoot(rootDir)).digest("hex").slice(0, 16);
}

function sessionFilePath(rootDir: string): string {
  return join(sessionsDir(), `${sessionKey(rootDir)}.json`);
}

function directiveFilePath(rootDir: string): string {
  return join(sessionsDir(), `${sessionKey(rootDir)}-directive.json`);
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export function registerCanvasSession(rootDir: string, url: string, port: number): void {
  try {
    mkdirSync(sessionsDir(), { recursive: true });
    const record: CanvasSessionRecord = {
      url,
      port,
      pid: process.pid,
      rootDir: resolve(rootDir),
      startedAt: new Date().toISOString(),
    };
    writeFileSync(sessionFilePath(rootDir), JSON.stringify(record, null, 2), "utf8");
  } catch {
    // Best-effort session registration; never fail canvas startup.
  }
}

export function unregisterCanvasSession(rootDir: string): void {
  try {
    const file = sessionFilePath(rootDir);
    if (existsSync(file)) unlinkSync(file);
  } catch {
    // Ignore cleanup errors on shutdown.
  }
}

function parseSessionFile(filePath: string): CanvasSessionRecord | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    if (
      typeof rec["url"] !== "string" ||
      typeof rec["port"] !== "number" ||
      typeof rec["pid"] !== "number" ||
      typeof rec["rootDir"] !== "string" ||
      typeof rec["startedAt"] !== "string"
    ) {
      return null;
    }
    if (!/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(rec["url"])) return null;
    if (!isProcessAlive(rec["pid"])) return null;
    return {
      url: rec["url"],
      port: rec["port"],
      pid: rec["pid"],
      rootDir: rec["rootDir"],
      startedAt: rec["startedAt"],
    };
  } catch {
    return null;
  }
}

export function findMostRecentCanvasSession(): CanvasSessionRecord | null {
  const dir = sessionsDir();
  if (!existsSync(dir)) return null;
  let newest: CanvasSessionRecord | null = null;
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json") || name.endsWith("-directive.json")) continue;
      const rec = parseSessionFile(join(dir, name));
      if (!rec) continue;
      if (!newest || rec.startedAt > newest.startedAt) newest = rec;
    }
  } catch {
    return null;
  }
  return newest;
}

export function findActiveCanvasSession(rootDir: string): CanvasSessionRecord | null {
  const exact = parseSessionFile(sessionFilePath(rootDir));
  if (exact) return exact;
  const dir = sessionsDir();
  if (!existsSync(dir)) return null;
  const target = normalizedRoot(rootDir);
  let fallback: CanvasSessionRecord | null = null;
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json") || name.endsWith("-directive.json")) continue;
      const rec = parseSessionFile(join(dir, name));
      if (!rec) continue;
      const cand = normalizedRoot(rec.rootDir);
      if (cand === target || target.startsWith(`${cand}/`) || cand.startsWith(`${target}/`)) {
        return rec;
      }
      if (!fallback || rec.startedAt > fallback.startedAt) fallback = rec;
    }
  } catch {
    return null;
  }
  return fallback;
}

export function readLatestCanvasDirective(
  rootDir: string,
  maxAgeMs = 10 * 60 * 1000,
): CanvasDirective | null {
  try {
    const file = directiveFilePath(rootDir);
    if (!existsSync(file)) return null;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as CanvasDirective;
    if (!parsed || typeof parsed !== "object" || !("issuedAt" in parsed)) return null;
    const age = Date.now() - Date.parse(parsed.issuedAt);
    if (!Number.isFinite(age) || age > maxAgeMs) return null;
    return parsed;
  } catch {
    return null;
  }
}

let directiveSeq = Date.now();

export function dispatchCanvasDirective(
  rootDir: string,
  payload:
    | { readonly kind: "workspace"; readonly config?: string }
    | { readonly kind: "focus"; readonly stop: DirectorStop }
    | {
        readonly kind: "tour";
        readonly title: string;
        readonly summary?: string;
        readonly steps: readonly DirectorStop[];
      }
    | {
        readonly kind: "feature-story";
        readonly story: ProductCapabilityMap;
      },
): {
  readonly delivered: boolean;
  readonly canvasUrl: string | null;
  readonly directive: CanvasDirective;
} {
  directiveSeq += 1;
  const resolvedRoot = resolve(rootDir);
  const directive: CanvasDirective =
    payload.kind === "workspace"
      ? {
          kind: "workspace",
          seq: directiveSeq,
          issuedAt: new Date().toISOString(),
          rootDir: resolvedRoot,
          ...(payload.config ? { config: payload.config } : {}),
        }
      : payload.kind === "focus"
        ? {
            kind: "focus",
            seq: directiveSeq,
            issuedAt: new Date().toISOString(),
            rootDir: resolvedRoot,
            stop: payload.stop,
          }
        : payload.kind === "tour"
          ? {
              kind: "tour",
              seq: directiveSeq,
              issuedAt: new Date().toISOString(),
              rootDir: resolvedRoot,
              title: payload.title,
              ...(payload.summary ? { summary: payload.summary } : {}),
              steps: payload.steps,
            }
          : {
              kind: "feature-story",
              seq: directiveSeq,
              issuedAt: new Date().toISOString(),
              rootDir: resolvedRoot,
              story: payload.story,
            };

  const session = findActiveCanvasSession(rootDir);
  const targetRoot = session?.rootDir ?? rootDir;

  try {
    mkdirSync(sessionsDir(), { recursive: true });
    writeFileSync(directiveFilePath(targetRoot), JSON.stringify(directive, null, 2), "utf8");
  } catch {
    // Ignore disk persistence error if home dir is read-only.
  }

  if (!session) {
    return { delivered: false, canvasUrl: null, directive };
  }

  // Non-blocking loopback HTTP push to wake SSE browser tabs in <10ms.
  try {
    const body = Buffer.from(JSON.stringify(directive), "utf8");
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port: session.port,
        path: "/agent/directive",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": body.length,
          "X-CodeMap": "canvas",
        },
        timeout: 2500,
      },
      (res) => {
        res.resume();
      },
    );
    req.on("error", () => {
      // Canvas session may have just exited; directive file still holds latest command.
    });
    req.write(body);
    req.end();
    return { delivered: true, canvasUrl: session.url, directive };
  } catch {
    return { delivered: false, canvasUrl: session.url, directive };
  }
}
