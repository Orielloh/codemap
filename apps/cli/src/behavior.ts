import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { emitSuite, type TypeScriptProject } from "@codemap/typescript-analysis";
import { copyInputs, stagingRoot } from "./isolation.js";

export const testPolicy = {
  runner: "node:test",
  timeoutMs: 15000,
  maxOutputBytes: 65536,
  node: process.version,
};
const reporter = new URL("./suite-reporter.js", import.meta.url);
const recorder = new URL("./runtime-recorder.js", import.meta.url);
export const runtimeOutputBytes = 384 * 1024;

function counts(text: string) {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (
    !value ||
    typeof value !== "object" ||
    !("passed" in value) ||
    !("failed" in value) ||
    !("skipped" in value) ||
    !("identity" in value)
  )
    return;
  const { passed, failed, skipped, identity } = value;
  if (
    typeof passed !== "number" ||
    typeof failed !== "number" ||
    typeof skipped !== "number" ||
    typeof identity !== "string" ||
    ![passed, failed, skipped].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    !/^[a-f0-9]{64}$/.test(identity)
  )
    return;
  return {
    passed,
    failed,
    skipped,
    identity,
    ...("observations" in value ? { observations: value.observations } : {}),
    ...("outcomes" in value ? { outcomes: value.outcomes } : {}),
    ...("records" in value ? { records: value.records } : {}),
  };
}

type SuiteResult = {
  passed: boolean;
  tests?: NonNullable<ReturnType<typeof counts>>;
  reason?: string;
};

export function behavior(
  index: ReturnType<TypeScriptProject["index"]>,
  files: ReadonlyMap<string, string>,
  suite: string,
  changed: Iterable<string>,
): SuiteResult {
  const runtime = emitSuite(index, files, suite);
  for (const path of changed)
    if (!runtime.has(path.replace(/\.ts$/, ".js")))
      return { passed: false, reason: "Suite does not import every changed module." };
  return runSuite(runtime, suite);
}

export function runSuite(
  runtime: ReadonlyMap<string, string>,
  suite: string,
  mode: "normal" | "coverage" | { events: number } = "normal",
): SuiteResult {
  const instrumented = mode === "coverage" || (typeof mode === "object" && mode.events > 0);
  const root = mkdtempSync(join(stagingRoot(), "codemap-test-"));
  try {
    copyInputs(root, runtime);
    writeFileSync(join(root, "package.json"), '{"type":"module"}', { flag: "wx" });
    const result = spawnSync(
      process.execPath,
      [
        "--permission",
        `--allow-fs-read=${root}`,
        `--allow-fs-read=${fileURLToPath(reporter)}`,
        `--allow-fs-read=${fileURLToPath(recorder)}`,
        "--max-old-space-size=256",
        "--test",
        "--test-isolation=none",
        ...(instrumented ? [`--import=${reporter.href}`] : []),
        `--test-reporter=${reporter.href}`,
        `./${suite.replace(/\.ts$/, ".js")}`,
      ],
      {
        cwd: root,
        env:
          typeof mode === "object"
            ? { CODEMAP_EVENTS: String(mode.events) }
            : instrumented
              ? { CODEMAP_EVALUATION: "1" }
              : {},
        shell: false,
        windowsHide: true,
        encoding: "utf8",
        timeout: testPolicy.timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: typeof mode === "object" ? runtimeOutputBytes : testPolicy.maxOutputBytes,
      },
    );
    if (result.error)
      return {
        passed: false,
        reason: result.error.message.includes("ETIMEDOUT")
          ? "Test timeout."
          : "Test process failed or exceeded its output limit.",
      };
    const tests = counts(result.stdout);
    if (!tests)
      return {
        passed: false,
        reason: "No valid test report. Check the suite and runtime restrictions.",
      };
    const passed = result.status === 0 && tests.passed > 0 && !tests.failed && !tests.skipped;
    return {
      passed,
      tests,
      ...(passed ? {} : { reason: "The suite failed, skipped tests or ran no tests." }),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
