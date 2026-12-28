#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startCanvas } from "./canvas.js";
import { gitHookStatus, installGitHook, uninstallGitHook } from "./hooks.js";

const here = dirname(fileURLToPath(import.meta.url));

function readVersion(): string {
  for (const rel of ["../package.json", "../../package.json"]) {
    const candidate = join(here, rel);
    if (!existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(readFileSync(candidate, "utf8")) as { version?: unknown };
      if (typeof parsed.version === "string" && parsed.version.trim()) return parsed.version.trim();
    } catch {
      // Ignore unreadable package manifest
    }
  }
  return "0.1.0";
}

const helpText = `CodeMap v${readVersion()} — Google Maps for code (local-first, zero telemetry)

Usage:
  codemap [dir | github-url] [--port <n>] [--no-open]   Open the live visual architecture map
  codemap --blueprint [dir] [--port <n>] [--no-open]    Start Greenfield Blueprint Studio in a folder
  codemap mcp [repo-name] [tsconfig.json]               Run the stdio MCP server for AI agents
  codemap report [repo-name] [--diff [ref]] [--svg]     Print Markdown/Mermaid PR report or SVG map
  codemap check [repo-name] [tsconfig.json]             Run architecture diagnostics & guardrails (CI)
  codemap verify-blueprint [repo-name]                  Verify code against codemap.blueprint.json (CI)
  codemap hooks [install | uninstall | status]          Manage local pre-push guardrail Git hook
  codemap --help | --version                            Show help or version

Examples:
  npx codemap                                           Map the current folder in your browser
  npx codemap https://github.com/owner/repo             Clone & map a public GitHub repository
  npx codemap --blueprint ./my-new-app                  Design a greenfield system before coding
  npx codemap mcp                                       Connect Claude Code, Cursor, or Codex via MCP
  npx codemap report --diff HEAD~1                      Generate a PR architecture diff brief
`;

function runScript(
  scriptName: string,
  scriptArgs: readonly string[],
  extraEnv?: NodeJS.ProcessEnv,
) {
  const scriptPath = join(here, scriptName);
  const child = spawn(process.execPath, [scriptPath, ...scriptArgs], {
    stdio: "inherit",
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
  });
  const forwardSignal = (sig: NodeJS.Signals) => {
    if (child.exitCode === null && child.signalCode === null) child.kill(sig);
  };
  process.on("SIGINT", () => forwardSignal("SIGINT"));
  process.on("SIGTERM", () => forwardSignal("SIGTERM"));
  child.on("exit", (code, signal) => {
    if (signal) process.exit(1);
    process.exit(code ?? 0);
  });
}

const args = process.argv.slice(2);
const first = args[0];

if (first === "--help" || first === "-h" || first === "help") {
  process.stdout.write(helpText);
} else if (first === "--version" || first === "-v" || first === "version") {
  process.stdout.write(`codemap v${readVersion()}\n`);
} else if (first === "mcp") {
  runScript("mcp.js", args.slice(1));
} else if (first === "report") {
  const rest = args.slice(1);
  const hasRepo = rest[0] !== undefined && !rest[0].startsWith("--");
  const repoArgs = hasRepo ? rest : ["project", ...rest];
  runScript("index.js", ["--report", ...repoArgs]);
} else if (first === "check") {
  const rest = args.slice(1);
  const hasRepo = rest[0] !== undefined && !rest[0].startsWith("--");
  const repoArgs = hasRepo ? rest : ["project", ...rest];
  runScript("index.js", ["--diagnostics", ...repoArgs]);
} else if (first === "verify-blueprint") {
  runScript("index.js", ["--blueprint", ...args.slice(1)]);
} else if (first === "hooks") {
  const action = args[1] ?? "status";
  try {
    if (action === "install") {
      const res = installGitHook(process.cwd());
      process.stdout.write(
        `${res.updated ? "Updated" : "Installed"} CodeMap pre-push hook at ${res.hookPath}\n`,
      );
    } else if (action === "uninstall" || action === "remove") {
      const res = uninstallGitHook(process.cwd());
      process.stdout.write(
        res.removed
          ? `Removed CodeMap pre-push hook from ${res.hookPath}\n`
          : "No CodeMap pre-push hook was installed.\n",
      );
    } else if (action === "status") {
      const st = gitHookStatus(process.cwd());
      if (!st.gitFound) {
        process.stdout.write("Not a git repository.\n");
      } else {
        process.stdout.write(
          `CodeMap pre-push hook: ${st.installed ? "installed" : "not installed"} (${st.hookPath})\n` +
            `codemap.json guardrails: ${st.hasPolicy ? "present" : "none"}\n` +
            `codemap.blueprint.json: ${st.hasBlueprint ? "present" : "none"}\n`,
        );
      }
    } else {
      process.stderr.write(
        `Unknown hooks subcommand: ${action}. Use install, uninstall, or status.\n`,
      );
      process.exitCode = 1;
    }
  } catch (err) {
    process.stderr.write(`codemap hooks: ${err instanceof Error ? err.message : "Failed"}\n`);
    process.exitCode = 1;
  }
} else if (first === "--project" || first === "--diagnostics" || first === "--report") {
  runScript("index.js", args);
} else if (first === "analyze") {
  runScript("index.js", args.slice(1));
} else {
  // Default: launch visual Canvas server (supports optional target dir / GitHub URL / --blueprint)
  let portEnv: string | undefined;
  let noOpen = false;
  let blueprintMode = first === "blueprint";
  const positional: string[] = [];
  const startIdx = blueprintMode ? 1 : 0;

  for (let i = startIdx; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--no-open") {
      noOpen = true;
    } else if (a === "--blueprint") {
      blueprintMode = true;
    } else if (a === "--port" && args[i + 1]) {
      portEnv = args[i + 1];
      i++;
    } else if (a.startsWith("--port=")) {
      portEnv = a.slice("--port=".length);
    } else {
      positional.push(a);
    }
  }

  const canvasArgs = blueprintMode
    ? ["--blueprint", ...(positional.length ? positional : ["."])]
    : positional;
  const parsedPort = portEnv !== undefined ? Number(portEnv) : undefined;
  startCanvas({
    args: canvasArgs,
    ...(parsedPort !== undefined && Number.isInteger(parsedPort) && parsedPort >= 0
      ? { port: parsedPort }
      : {}),
    autoOpen: !noOpen,
  });
}
