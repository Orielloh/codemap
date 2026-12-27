import { createHash } from "node:crypto";
import type { ProjectIndex } from "@codemap/air";
import ts from "typescript";
import { assertionSites } from "./assertions.js";
import { loadConfiguration, relativePath, root } from "./configuration.js";
import {
  AnalysisInputError,
  isJavaScriptSource,
  isProjectConfig,
  isProjectInput,
  isRelativePath,
  projectLimits,
  validateRepository,
} from "./input.js";
import { buildProgram } from "./project-program.js";
import { semanticQueries } from "./semantics.js";
import { checkSyntax } from "./static-declarations.js";
import { indexModules } from "./symbols.js";

function capture(input: ReadonlyMap<string, string>, config: string, signal?: AbortSignal) {
  if (input.size > projectLimits.files)
    throw new AnalysisInputError("Project file limit exceeded.");
  const files = new Map<string, string>();
  const seen = new Set<string>();
  const hash = createHash("sha256").update(JSON.stringify(config));
  const metadata = createHash("sha256");
  let bytes = 0;
  for (const path of [...input.keys()].sort()) {
    signal?.throwIfAborted();
    if (
      (!isProjectInput(path) && !isJavaScriptSource(path)) ||
      !isRelativePath(path) ||
      seen.has(path.toLowerCase())
    ) {
      throw new AnalysisInputError("Invalid or ambiguous project path.");
    }
    seen.add(path.toLowerCase());
    const text = input.get(path);
    if (text === undefined) throw new AnalysisInputError("Project changed during capture.");
    bytes += Buffer.byteLength(text);
    if (bytes > projectLimits.bytes) throw new AnalysisInputError("Project exceeds 64 MiB.");
    const pair = JSON.stringify([path, text]);
    hash.update(pair);
    if (path.endsWith(".json")) metadata.update(pair);
    files.set(`${root}/${path}`, text);
  }
  return { files, revision: `sha256:${hash.digest("hex")}`, metadata: metadata.digest("hex") };
}

function collectPackageDeps(files: ReadonlyMap<string, string>): readonly string[] {
  const deps = new Set<string>();
  for (const [path, text] of files) {
    if (!path.endsWith("/package.json")) continue;
    try {
      const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      for (const field of ["dependencies", "devDependencies", "peerDependencies"] as const) {
        const block = (parsed as Record<string, unknown>)[field];
        if (block && typeof block === "object" && !Array.isArray(block)) {
          for (const key of Object.keys(block)) deps.add(key);
        }
      }
    } catch {
      // Malformed non-workspace package.json is ignored for framework hints.
    }
  }
  return [...deps].sort();
}

export class TypeScriptProject {
  readonly #repository: string;
  readonly #config: string;
  #previous?: { metadata: string; sources: ReadonlyMap<string, ts.SourceFile> };

  constructor(repository: string, config = "tsconfig.json") {
    validateRepository(repository);
    if (!isProjectConfig(config) || !isRelativePath(config)) {
      throw new AnalysisInputError("Expected a relative TypeScript project configuration path.");
    }
    this.#repository = repository;
    this.#config = config;
  }

  index(input: ReadonlyMap<string, string>, signal?: AbortSignal): ProjectIndex {
    return this.analyze(input, signal).index;
  }

  analyze(input: ReadonlyMap<string, string>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { files, revision, metadata } = capture(input, this.#config, signal);
    const entry = `${root}/${this.#config}`;
    const workspace = loadConfiguration(files, entry);
    const previous =
      this.#previous?.metadata === metadata
        ? this.#previous.sources
        : new Map<string, ts.SourceFile>();
    const compilation = buildProgram(files, workspace, previous, signal);
    const { program, sources } = compilation;
    checkSyntax(program, relativePath);
    const definitions = indexModules(this.#repository, compilation, signal);
    signal?.throwIfAborted();
    this.#previous = { metadata, sources };
    const index: ProjectIndex = {
      schemaVersion: 2,
      scope: "typescript-project",
      evidence: "static",
      repository: this.#repository,
      config: this.#config,
      analyzer: `typescript@${ts.version}`,
      revision,
      modules: definitions.modules,
    };
    function semanticIssues() {
      return program
        .getSemanticDiagnostics()
        .filter((issue) => issue.category === ts.DiagnosticCategory.Error)
        .map((issue) => ({
          path: issue.file ? relativePath(issue.file.fileName) : null,
          code: issue.code,
          message: ts.flattenDiagnosticMessageText(issue.messageText, " "),
        }));
    }
    return {
      index,
      semanticIssues,
      assertionSites(path: string) {
        const file = sources.get(`${root}/${path}`);
        if (!file) throw new AnalysisInputError("Missing assertion source.");
        return assertionSites(file, definitions.checker);
      },
      ...semanticQueries(
        index,
        definitions,
        files.get(`${root}/codemap.json`),
        collectPackageDeps(files),
      ),
    };
  }
}
