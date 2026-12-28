import { createHash } from "node:crypto";
import { posix } from "node:path";

export {
  type ArchitectureBlueprint,
  type ArchitectureDiff,
  analyzeRuntimeSeams,
  type BlueprintFunction,
  type BlueprintLink,
  type BlueprintModule,
  type BlueprintReconciliation,
  type BlueprintRole,
  type BlueprintRule,
  type BlueprintTemplateId,
  type BoundaryRule,
  type BoundaryViolation,
  blueprintToBuildSequence,
  buildCapabilityMap,
  buildCustomFeatureStory,
  type CapabilityLayer,
  type CustomFeatureModuleSpec,
  createStarterBlueprint,
  diffArchitectures,
  discoverProductCapabilities,
  type ExecutionEvent,
  evaluateGuardrails,
  explainLogicNode,
  exportArchitectureMarkdown,
  exportFeatureMarkdown,
  exportLogicMarkdown,
  formatBlueprintAgentBrief,
  formatCodemapPolicyJson,
  formatRefactorBrief,
  type GuardrailReport,
  type MoveProposal,
  normalizeHttpRoute,
  type ProductCapabilityMap,
  type ProductCapabilitySummary,
  type ProjectIndex,
  parseBlueprint,
  type RefactorPlan,
  type RuntimeEndpoint,
  type RuntimeSeam,
  type RuntimeSeamKind,
  type RuntimeSeamReport,
  recommendMoveTargets,
  reconcileBlueprint,
  renderArchitectureSvg,
  type SharedTableCoupling,
  seedBlueprintFromIndex,
  simulateFolderRefactor,
  suggestStarterGuardrails,
} from "@codemap/air";
export { prepareExecution } from "./execution.js";

import {
  type ArchitectureSnapshot,
  createSnapshot,
  type DependencyDeclaration,
  type Resolution,
} from "@codemap/air";
import ts from "typescript";
import { AnalysisInputError, maxSourceBytes, validateSelection } from "./input.js";
import { checkSyntax, staticDeclarations } from "./static-declarations.js";

export { prepareEvaluation } from "./evaluation.js";
export {
  emitSuite,
  type ImplementationPlan,
  planImplementation,
  verifyImplementation,
} from "./implementation.js";
export {
  isGoManifest,
  isGoSource,
  isJavaScriptSource,
  isPortableSegment,
  isProjectInput,
  isPythonManifest,
  isPythonSource,
  isRustManifest,
  isRustSource,
  projectLimits,
} from "./input.js";
export { PolyglotProject } from "./polyglot.js";
export { TypeScriptProject } from "./project.js";
export { AnalysisInputError, maxSourceBytes, validateSelection };

const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.Latest,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  jsx: ts.JsxEmit.Preserve,
  noEmit: true,
  noLib: true,
  noResolve: true,
  types: [],
};

// All compiler reads stay within the supplied selection, including triple-slash references.
function compilerHost(files: ReadonlyMap<string, string>): ts.CompilerHost {
  return {
    fileExists: (path) => files.has(path),
    readFile: (path) => files.get(path),
    getSourceFile(path, target) {
      const text = files.get(path);
      return text === undefined ? undefined : ts.createSourceFile(path, text, target);
    },
    writeFile() {
      throw new Error("Read-only analysis cannot emit files");
    },
    getDefaultLibFileName: () => "lib.d.ts",
    getCurrentDirectory: () => "",
    getCanonicalFileName: (path) => path,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
}

function resolve(source: string, specifier: string, host: ts.CompilerHost): Resolution {
  if (
    !/^\.{1,2}\//.test(specifier) ||
    /[\\?#]/.test(specifier) ||
    specifier.endsWith(".d.ts") ||
    !/\.[jt]sx?$/.test(specifier)
  ) {
    return { status: "unresolved", reason: "unsupported-specifier" };
  }
  const path = posix.join(posix.dirname(source), specifier);
  if (path.startsWith("../")) return { status: "unresolved", reason: "outside-root" };

  // Extension substitution is useful for emitted JS paths but can redirect an explicit .tsx to .ts.
  if (/\.tsx?$/.test(specifier)) {
    return host.fileExists(path)
      ? { status: "resolved", target: path }
      : { status: "unresolved", reason: "not-in-selection" };
  }
  const { resolvedModule } = ts.resolveModuleName(
    specifier,
    source,
    options,
    host,
    undefined,
    undefined,
    ts.ModuleKind.ESNext,
  );
  return resolvedModule
    ? { status: "resolved", target: resolvedModule.resolvedFileName }
    : { status: "unresolved", reason: "not-in-selection" };
}

function declarations(source: ts.SourceFile, host: ts.CompilerHost): DependencyDeclaration[] {
  const result: DependencyDeclaration[] = [];
  for (const { node, literal, typeOnly } of staticDeclarations(source)) {
    result.push({
      kind: ts.isImportDeclaration(node) ? "import" : "re-export",
      typeOnly,
      specifier: literal.text,
      range: { start: node.getStart(source), end: node.end },
      resolution: resolve(source.fileName, literal.text, host),
    });
  }
  return result;
}

export function analyzeTypeScript(
  repository: string,
  files: ReadonlyMap<string, string>,
): ArchitectureSnapshot {
  const paths = [...files.keys()];
  validateSelection(repository, paths);
  paths.sort();
  let bytes = 0;
  const hash = createHash("sha256");
  for (const path of paths) {
    const text = files.get(path);
    if (text === undefined) throw new Error("Selection changed during analysis");
    bytes += Buffer.byteLength(text);
    if (bytes > maxSourceBytes) throw new AnalysisInputError("Selection exceeds 4 MiB.");
    hash.update(JSON.stringify([path, text]));
  }

  const host = compilerHost(files);
  const program = ts.createProgram(paths, options, host);
  checkSyntax(program, (path) => path);
  const modules = paths.map((path) => {
    const file = program.getSourceFile(path);
    if (!file) throw new Error(`Compiler omitted selected file: ${path}`);
    return { path, length: file.text.length, declarations: declarations(file, host) };
  });
  return createSnapshot(
    {
      repository,
      revision: `sha256:${hash.digest("hex")}`,
      analyzer: `typescript@${ts.version}`,
    },
    modules,
  );
}
