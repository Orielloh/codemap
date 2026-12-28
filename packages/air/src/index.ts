import type { AnalysisContext, SourceRange } from "./project.js";

export {
  type ArchitectureBlueprint,
  type BlueprintFunction,
  type BlueprintLink,
  type BlueprintLinkStatus,
  type BlueprintModule,
  type BlueprintModuleStatus,
  type BlueprintReconciliation,
  type BlueprintRole,
  type BlueprintRule,
  type BlueprintRuleViolation,
  type BlueprintTemplateId,
  blueprintToBuildSequence,
  createStarterBlueprint,
  formatBlueprintAgentBrief,
  parseBlueprint,
  type ReconciledBlueprintLink,
  type ReconciledBlueprintModule,
  reconcileBlueprint,
  seedBlueprintFromIndex,
  type UnplannedModuleDrift,
} from "./blueprint.js";
export {
  type BuildEdge,
  type BuildLevel,
  type BuildSequence,
  type BuildStep,
  buildAreaFileOrder,
  buildFeatureBuildOrder,
  buildFunctionOrder,
  buildSystemOrder,
  type ChallengeResult,
  evaluateChallengePick,
} from "./build-order.js";
export {
  buildCapabilityMap,
  buildCustomFeatureStory,
  type CapabilityEdge,
  type CapabilityLayer,
  type CapabilityModule,
  type CustomFeatureModuleSpec,
  type CustomFeatureStorySpec,
  capabilityLayerLabels,
  capabilityLayerOrder,
  classifyCapabilityLayer,
  discoverProductCapabilities,
  type ProductCapabilityMap,
  type ProductCapabilitySummary,
} from "./capabilities.js";
export type { DiagnosticRule } from "./diagnostic-rules.js";
export {
  type DiagnosticEvidence,
  type DiagnosticPolicy,
  type Diagnostics,
  diagnose,
  type Finding,
} from "./diagnostics.js";
export {
  type ArchitectureDiff,
  type DiffStatus,
  diffArchitectures,
  type EdgeDiff,
  type ImpactedFeature,
  type ModuleDiff,
} from "./diff.js";
export {
  coverageFor,
  type Evaluation,
  type EvaluationCase,
  evaluationCaseLimit,
  evaluationPlan,
  evaluationPrompt,
  readEvaluation,
} from "./evaluation.js";
export {
  type Execution,
  type ExecutionCase,
  type ExecutionEvent,
  executionLimit,
  readExecution,
} from "./execution.js";
export {
  exportArchitectureMarkdown,
  exportFeatureMarkdown,
  exportLogicMarkdown,
  renderArchitectureSvg,
} from "./export.js";
export {
  buildFeatureEvolution,
  buildFeatureMap,
  discoverPlatformFeatures,
  type FeatureCategory,
  type FeatureEdge,
  type FeatureEvolution,
  type FeatureEvolutionEdge,
  type FeatureEvolutionFolder,
  type FeatureEvolutionModule,
  type FeatureMap,
  type FeatureStage,
  featureEvolutionLimit,
  type PlatformFeature,
} from "./feature-map.js";
export {
  analyzeFolderBoundaries,
  type CohesionGrade,
  directoryOf,
  type FolderAnalysis,
  type FolderArchetype,
  type FolderBoundary,
  type FolderSubcluster,
  isGeneratedPath,
  isTestOrBenchPath,
  type PlacementCandidate,
} from "./folders.js";
export {
  type DetectedFramework,
  detectFrameworks,
  type FrameworkContext,
  type FrameworkId,
  type FrameworkModuleHint,
} from "./frameworks.js";
export {
  analyzeGoProject,
  buildGoFileLogic,
  extractGoManifestDeps,
  extractGoManifestInfo,
} from "./go.js";
export {
  type BoundaryRule,
  type BoundaryViolation,
  defaultScopeForPath,
  type EvaluatedGuardrail,
  evaluateGuardrails,
  formatCodemapPolicyJson,
  type GuardrailReport,
  type SuggestedGuardrail,
  suggestStarterGuardrails,
} from "./guardrails.js";
export {
  answerMapQuestion,
  buildRepoTour,
  explainLogicNode,
  type GuideAction,
  type GuideAnswer,
  type PlainExplanation,
  type RepoTour,
  type RepoTourStep,
} from "./guide.js";
export {
  type ArchitectureIntent,
  analyzeArchitectureIntent,
  type GroupIntent,
  groupKeyOf,
  type ModuleIntent,
  type ModuleRole,
} from "./intent.js";
export {
  buildLogicDiagram,
  type LogicDiagram,
  type LogicEdge,
  type LogicNode,
  type LogicNodeKind,
} from "./logic.js";
export {
  type AnalysisContext,
  type IndexedModule,
  type IndexedSymbol,
  type ModuleDependency,
  moduleId,
  type ProjectIndex,
  type SourceRange,
  type SymbolLink,
  symbolId,
} from "./project.js";
export {
  type Change,
  type Connection,
  type Design,
  type Port,
  Proposal,
  type ProposalBase,
  ProposalError,
  proposalBase,
  type Version,
} from "./proposal.js";
export {
  analyzePythonProject,
  buildPythonFileLogic,
  extractPythonManifestDeps,
  type PythonFileLogic,
  type PythonFunctionSummary,
} from "./python.js";
export {
  type FolderCohesionDelta,
  formatRefactorBrief,
  type ImportRewrite,
  type MoveProposal,
  type MoveRecommendation,
  normalizeTargetFolder,
  type PlannedFileMove,
  type RefactorPlan,
  recommendMoveTargets,
  simulateFolderRefactor,
} from "./refactor.js";
export {
  analyzeRustProject,
  buildRustFileLogic,
  extractRustManifestDeps,
} from "./rust.js";
export {
  analyzeRuntimeSeams,
  normalizeHttpRoute,
  type RuntimeEndpoint,
  type RuntimeSeam,
  type RuntimeSeamKind,
  type RuntimeSeamReport,
  type SharedTableCoupling,
} from "./seams.js";
export {
  compareExecutions,
  cpuCostUsd,
  failureImpact,
  type Invocation,
  timeline,
} from "./timeline.js";
export {
  type Direction,
  type FunctionTrace,
  type Guard,
  type Operation,
  type Step,
  type TraceQuery,
  traceFunctions,
  traceLimit,
  UnknownOperationError,
} from "./trace.js";
export { type DeclarationChange, transactionChanges } from "./transaction.js";

export type Resolution =
  | { readonly status: "resolved"; readonly target: string }
  | {
      readonly status: "unresolved";
      readonly reason: "not-in-selection" | "outside-root" | "unsupported-specifier";
    };

export interface DependencyDeclaration {
  readonly kind: "import" | "re-export";
  readonly typeOnly: boolean;
  readonly specifier: string;
  /** Half-open offsets in the original UTF-16 text, including any BOM. */
  readonly range: SourceRange;
  readonly resolution: Resolution;
}

interface Module {
  readonly path: string;
  readonly length: number;
}

interface AnalyzedModule extends Module {
  readonly declarations: readonly DependencyDeclaration[];
}

interface Relationship extends DependencyDeclaration {
  readonly id: string;
  readonly source: string;
}

export interface ArchitectureSnapshot extends AnalysisContext {
  readonly schemaVersion: 1;
  readonly evidence: "static";
  readonly scope: "selected-module-declarations";
  readonly modules: readonly Module[];
  readonly relationships: readonly Relationship[];
}

export function createSnapshot(
  context: AnalysisContext,
  sources: readonly AnalyzedModule[],
): ArchitectureSnapshot {
  const paths = new Set<string>();
  const modules: Module[] = [];
  for (const { path, length } of sources) {
    if (paths.has(path)) throw new Error(`Duplicate module: ${path}`);
    if (!path || !Number.isSafeInteger(length) || length < 0) {
      throw new Error("Invalid source module");
    }
    paths.add(path);
    modules.push({ path, length });
  }

  const relationships: Relationship[] = [];
  for (const { path, length, declarations } of sources) {
    const starts = new Set<number>();
    for (const declaration of declarations) {
      const {
        range: { start, end },
        resolution,
      } = declaration;
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        start >= end ||
        end > length
      ) {
        throw new Error(`Invalid evidence range in ${path}`);
      }
      if (resolution.status === "resolved" && !paths.has(resolution.target)) {
        throw new Error(`Unknown relationship target in ${path}`);
      }
      if (starts.has(start)) throw new Error(`Duplicate relationship at ${path}#${start}`);
      starts.add(start);
      relationships.push({ ...declaration, id: `${path}#${start}`, source: path });
    }
  }

  return {
    ...context,
    schemaVersion: 1,
    evidence: "static",
    scope: "selected-module-declarations",
    modules,
    relationships,
  };
}
