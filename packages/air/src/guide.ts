import type { PlatformFeature } from "./feature-map.js";
import type { FolderAnalysis } from "./folders.js";
import type { ArchitectureIntent } from "./intent.js";
import type { LogicNode } from "./logic.js";
import type { ProjectIndex } from "./project.js";

export interface PlainExplanation {
  readonly headline: string;
  readonly detail: string;
  readonly provenance: "deterministic";
}

export interface GuideAction {
  readonly kind: "overview" | "group" | "file" | "feature" | "changes" | "all-files";
  readonly label: string;
  readonly targetId?: string;
  readonly title?: string;
}

export interface RepoTourStep {
  readonly step: number;
  readonly chapter: string;
  readonly title: string;
  readonly narrative: string;
  readonly highlights: readonly string[];
  readonly action?: GuideAction;
}

export interface RepoTour {
  readonly repository: string;
  readonly revision: string;
  readonly provenance: "deterministic";
  readonly headline: string;
  readonly steps: readonly RepoTourStep[];
}

export interface GuideAnswer {
  readonly question: string;
  readonly title: string;
  readonly answer: string;
  readonly provenance: "deterministic";
  readonly bullets: readonly string[];
  readonly highlights: readonly string[];
  readonly actions: readonly GuideAction[];
}

function basename(path: string) {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

function cleanExpr(raw: string): string {
  return raw.replace(/\s+/g, " ").replace(/;$/, "").trim();
}

function humanizeCondition(raw: string): string {
  const expr = cleanExpr(raw);
  if (!expr || expr === "try block") return "Attempt this block safely and catch errors";

  // Loops
  const forOf = /^for\s*\(\s*(?:const|let|var)?\s*([^)]+?)\s+(?:of|in)\s+([^)]+)\)$/.exec(expr);
  if (forOf?.[1] && forOf[2]) {
    return `Repeat for each ${forOf[1].trim()} in ${forOf[2].trim()}`;
  }
  const pyFor = /^for\s+(.+?)\s+in\s+(.+)$/.exec(expr);
  if (pyFor?.[1] && pyFor[2]) {
    return `Repeat for each ${pyFor[1].trim()} in ${pyFor[2].trim()}`;
  }
  const whileLoop = /^while\s*\(?(.+?)\)?$/.exec(expr);
  if (whileLoop?.[1]) {
    return `Repeat while ${humanizeSimplePredicate(whileLoop[1])}`;
  }

  // Compound logical operators
  if (expr.includes(" && ")) {
    const parts = expr.split(" && ").slice(0, 2).map(humanizeSimplePredicate);
    return `Check if ${parts.join(" and ")}`;
  }
  if (expr.includes(" || ")) {
    const parts = expr.split(" || ").slice(0, 2).map(humanizeSimplePredicate);
    return `Check if ${parts.join(" or ")}`;
  }
  return `Check if ${humanizeSimplePredicate(expr)}`;
}

function humanizeSimplePredicate(raw: string): string {
  const expr = cleanExpr(raw).replace(/^\((.+)\)$/, "$1");

  // Negated membership: !map.has(x)
  const notHas = /^!([A-Za-z0-9_.?]+)\.has\(([^)]+)\)$/.exec(expr);
  if (notHas?.[1] && notHas[2]) {
    return `${notHas[2].trim()} is not in ${notHas[1]}`;
  }
  const has = /^([A-Za-z0-9_.?]+)\.has\(([^)]+)\)$/.exec(expr);
  if (has?.[1] && has[2]) {
    return `${has[1]} contains ${has[2].trim()}`;
  }

  // Negated length: !items.length
  const notLen = /^!([A-Za-z0-9_.?]+)\.length$/.exec(expr);
  if (notLen?.[1]) {
    return `${notLen[1]} is empty`;
  }
  const len = /^([A-Za-z0-9_.?]+)\.length$/.exec(expr);
  if (len?.[1]) {
    return `${len[1]} has items`;
  }

  // Negation: !x or not x
  const neg = /^(?:!|not\s+)([A-Za-z0-9_.?()]+)$/.exec(expr);
  if (neg?.[1]) {
    return `${neg[1]} is missing or false`;
  }

  // Comparisons
  const cmp = /^(.+?)\s*(===|!==|==|!=|<=|>=|<|>)\s*(.+)$/.exec(expr);
  if (cmp?.[1] && cmp[2] && cmp[3]) {
    const left = cmp[1].trim();
    const op = cmp[2];
    const right = cmp[3].trim();
    if (right === "0" && (op === "<=" || op === "<")) {
      return `${left} is ${op === "<=" ? "zero or negative" : "negative"}`;
    }
    if (right === "0" && op === ">") return `${left} is positive`;
    if (right === "null" || right === "undefined" || right === "None") {
      return op === "===" || op === "==" ? `${left} is empty` : `${left} is present`;
    }
    const opWords: Record<string, string> = {
      "===": "equals",
      "==": "equals",
      "!==": "does not equal",
      "!=": "does not equal",
      "<=": "is at most",
      ">=": "is at least",
      "<": "is less than",
      ">": "is greater than",
    };
    return `${left} ${opWords[op] ?? op} ${right}`;
  }

  return `${expr} is true`;
}

/**
 * Deterministically translates a Level 4 LogicNode into crystal-clear Plain English
 * for novices, with zero external calls and exact evidence grounding.
 */
export function explainLogicNode(node: LogicNode, params?: readonly string[]): PlainExplanation {
  const expr = cleanExpr(node.label);
  switch (node.kind) {
    case "start": {
      const m = /^([A-Za-z0-9_$.]+)\(([^)]*)\)$/.exec(expr);
      const name = m?.[1] ?? expr;
      const paramList = params?.length ? params.join(", ") : m?.[2]?.trim();
      return {
        headline: `Start ${name}()`,
        detail: paramList ? `Inputs: ${paramList}` : "No input parameters",
        provenance: "deterministic",
      };
    }
    case "decision":
      return {
        headline: humanizeCondition(expr),
        detail: expr,
        provenance: "deterministic",
      };
    case "call": {
      const assignCall =
        /^(?:(?:const|let|var)\s+(?:mut\s+)?)?([A-Za-z0-9_.[\]]+)\s*:?=\s*([A-Za-z0-9_$:.]+)\s*\(/.exec(
          expr,
        );
      if (assignCall?.[1] && assignCall[2]) {
        return {
          headline: `Compute ${assignCall[1]} using ${assignCall[2]}()`,
          detail: "Double-click or press Dive in to step inside this function",
          provenance: "deterministic",
        };
      }
      const name = expr.replace(/\(.*\)$/, "");
      return {
        headline: `Run internal helper ${name}()`,
        detail: "Double-click or press Dive in to step inside this function",
        provenance: "deterministic",
      };
    }
    case "external":
      return {
        headline: `Use external operation ${expr}`,
        detail: "Calls outside this codebase (runtime, library, or I/O)",
        provenance: "deterministic",
      };
    case "callback":
      return {
        headline: "Pass inline callback logic",
        detail: expr,
        provenance: "deterministic",
      };
    case "return": {
      const val = expr.replace(/^return\b/, "").trim();
      return {
        headline: val ? `Finish and return ${val}` : "Finish and return early",
        detail: expr,
        provenance: "deterministic",
      };
    }
    case "throw": {
      const msg = expr
        .replace(/^(?:(?:throw|raise)\s+(?:new\s+)?|(?:return\s+)?)(?:[A-Za-z0-9_.!]+)\s*\(?/, "")
        .replace(/\)+$/, "")
        .trim();
      return {
        headline: msg ? `Stop with error: ${msg}` : `Stop with error (${expr})`,
        detail: expr,
        provenance: "deterministic",
      };
    }
    case "action": {
      const push = /^([A-Za-z0-9_.]+)\.push\((.+)\)$/.exec(expr);
      if (push?.[1] && push[2]) {
        return {
          headline: `Add ${push[2].trim()} to ${push[1]}`,
          detail: expr,
          provenance: "deterministic",
        };
      }
      const setMap = /^([A-Za-z0-9_.]+)\.set\(([^,]+),\s*(.+)\)$/.exec(expr);
      if (setMap?.[1] && setMap[2] && setMap[3]) {
        return {
          headline: `Store ${setMap[2].trim()} in ${setMap[1]}`,
          detail: expr,
          provenance: "deterministic",
        };
      }
      const assign = /^(?:(?:const|let|var)\s+)?([A-Za-z0-9_.[\]]+)\s*=\s*(.+)$/.exec(expr);
      if (assign?.[1] && assign[2]) {
        return {
          headline: `Set ${assign[1]} to ${assign[2].trim()}`,
          detail: expr,
          provenance: "deterministic",
        };
      }
      if (/^except\b/.test(expr)) {
        return {
          headline: `Handle error (${expr})`,
          detail: expr,
          provenance: "deterministic",
        };
      }
      return {
        headline: `Perform step: ${expr}`,
        detail: expr,
        provenance: "deterministic",
      };
    }
  }
}

/**
 * Builds a structured 5-chapter interactive Onboarding Tour of any repository so a
 * newcomer understands the whole system's purpose, layers, folders, and features in minutes.
 */
export function buildRepoTour(
  index: ProjectIndex,
  intent: ArchitectureIntent,
  folders: FolderAnalysis,
  features: readonly PlatformFeature[],
): RepoTour {
  const groups = Object.values(intent.groups);
  const foundations = groups.filter((g) => g.kind === "foundation");
  const engines = groups.filter((g) => g.kind === "engine");
  const apps = groups.filter((g) => g.kind === "app");

  const stackNames = intent.frameworks.map((f) => f.label).slice(0, 4);
  const stackPhrase = stackNames.length ? ` built with ${stackNames.join(", ")}` : "";

  const steps: RepoTourStep[] = [];

  // Step 1: Big Picture
  const layerStory = [
    foundations.length ? `foundations (${foundations.map((g) => g.name).join(", ")})` : "",
    engines.length ? `core engines (${engines.map((g) => g.name).join(", ")})` : "",
    apps.length ? `apps (${apps.map((g) => g.name).join(", ")})` : "",
  ]
    .filter(Boolean)
    .join(" → ");

  steps.push({
    step: 1,
    chapter: "Big Picture",
    title: `How ${index.repository} is structured`,
    narrative: `${index.repository} contains ${plural(index.modules.length, "file")} organized across ${plural(groups.length, "area")}${stackPhrase}. Reading left-to-right shows how code flows: ${
      layerStory ||
      groups
        .map((g) => g.name)
        .slice(0, 4)
        .join(", ")
    }.`,
    highlights: groups.map((g) => g.key),
    action: { kind: "overview", label: "Show full overview" },
  });

  // Step 2: Core Foundation & Main Export
  const mainFoundation = foundations[0] ?? engines[0] ?? groups[0];
  if (mainFoundation) {
    const mainFile = mainFoundation.mainModulePath
      ? basename(mainFoundation.mainModulePath)
      : "its core files";
    steps.push({
      step: steps.length + 1,
      chapter: "Foundation",
      title: `Core building blocks live in ${mainFoundation.name}`,
      narrative: `${mainFoundation.summary} Inside ${mainFoundation.name}, everything converges into ${mainFile} which exports shared building blocks to the rest of the project.`,
      highlights: [
        mainFoundation.key,
        ...(mainFoundation.mainModuleId ? [mainFoundation.mainModuleId] : []),
      ],
      action: {
        kind: "group",
        targetId: mainFoundation.key,
        label: `Open ${mainFoundation.name} →`,
      },
    });
  }

  // Step 3: Entry Points & Where Execution Begins
  const entryModules = Object.values(intent.modules)
    .filter((m) => m.role === "entry-point" || m.role === "main-export")
    .sort((a, b) => b.importance - a.importance);
  const topEntry = entryModules.find((m) => m.role === "entry-point") ?? entryModules[0];
  if (topEntry) {
    const entryNames = entryModules
      .slice(0, 3)
      .map((m) => m.path)
      .join(", ");
    steps.push({
      step: steps.length + 1,
      chapter: "Starting Points",
      title: `Where the platform starts (${topEntry.path})`,
      narrative: `Key entry & export files are ${entryNames}. ${topEntry.intent}`,
      highlights: [topEntry.group, topEntry.id],
      action: {
        kind: "file",
        targetId: topEntry.id,
        label: `Explore ${basename(topEntry.path)} logic ↘`,
      },
    });
  }

  // Step 4: Folder Boundaries & Organization Health
  const folderList = Object.values(folders.folders);
  const misplacedCount = folders.misplaced.length;
  const topFolder = folderList.sort((a, b) => b.modules.length - a.modules.length)[0];
  steps.push({
    step: steps.length + 1,
    chapter: "Folder Health",
    title: misplacedCount
      ? `${plural(misplacedCount, "file")} may belong in a different folder`
      : `Cleanly organized across ${plural(folderList.length, "folder")}`,
    narrative: misplacedCount
      ? `Dashed folder frames show physical grouping. ${folders.misplaced[0]?.reason ?? ""}`
      : `Code is clustered cleanly across ${plural(folderList.length, "folder")}${topFolder ? ` (largest: ${topFolder.path}/ at ${topFolder.cohesionLabel})` : ""}, with no stranded production modules detected.`,
    highlights: misplacedCount
      ? folders.misplaced.map((m) => m.moduleId)
      : groups.map((g) => g.key),
    action: { kind: "all-files", label: "View all folders →" },
  });

  // Step 5: Top Platform Feature Evolution
  const topFeature = features.find((f) => f.category === "surface") ?? features[0];
  if (topFeature) {
    steps.push({
      step: steps.length + 1,
      chapter: "Features",
      title: `Trace a real feature end-to-end: ${topFeature.title}`,
      narrative: `This codebase exposes ${plural(features.length, "discovered feature")}. For example, "${topFeature.title}" — ${topFeature.summary}. Open its Feature Map to trace how every import builds up left-to-right into ${basename(topFeature.filePath)}.`,
      highlights: [topFeature.group, topFeature.moduleId],
      action: {
        kind: "feature",
        targetId: topFeature.moduleId,
        title: topFeature.title,
        label: `Map "${topFeature.title}" →`,
      },
    });
  }

  return {
    repository: index.repository,
    revision: index.revision,
    provenance: "deterministic",
    headline: `5-minute architectural walkthrough of ${index.repository}`,
    steps,
  };
}

/**
 * Deterministically answers plain-English questions about the codebase using verified
 * static graph facts, returning clear prose, evidence highlights, and 1-click actions.
 */
export function answerMapQuestion(
  rawQuestion: string,
  index: ProjectIndex,
  intent: ArchitectureIntent,
  folders: FolderAnalysis,
  features: readonly PlatformFeature[],
): GuideAnswer {
  const question = rawQuestion.trim();
  const q = question.toLowerCase();
  const allModules = Object.values(intent.modules);

  // 1. Recent changes / diff question
  if (
    /\b(change[ds]?|changing|diff|pr|commits?|edit(?:ed|s)?|agent|latest|modified|added)\b/.test(q)
  ) {
    return {
      question,
      title: "Inspect recent architectural changes",
      answer:
        "Switch to Changes mode to compare the live codebase against git history, see added/modified/removed files, detect new cross-folder connections, and list every impacted feature.",
      provenance: "deterministic",
      bullets: [
        "Green highlights show newly added files and links.",
        "Amber highlights show modified files and new cross-folder crossings.",
      ],
      highlights: [],
      actions: [{ kind: "changes", label: "Open Changes diff →" }],
    };
  }

  // 2. Folder placement / refactoring / misplaced files
  if (/\b(folders?|misplaced|wrong|refactor\w*|move[ds]?|cohesion|group\w*|clean\w*)\b/.test(q)) {
    if (folders.misplaced.length) {
      return {
        question,
        title: `${plural(folders.misplaced.length, "file")} flagged for folder review`,
        answer: `Found ${plural(folders.misplaced.length, "production module")} with stronger connections to another folder than to their current directory.`,
        provenance: "deterministic",
        bullets: folders.misplaced.slice(0, 5).map((m) => `${m.path}: ${m.reason}`),
        highlights: folders.misplaced.map((m) => m.moduleId),
        actions: [{ kind: "all-files", label: "Inspect folder boundaries →" }],
      };
    }
    const sorted = Object.values(folders.folders)
      .filter((f) => f.cohesion !== null)
      .sort((a, b) => (a.cohesion ?? 100) - (b.cohesion ?? 100));
    return {
      question,
      title: "Folder boundaries look well-grouped",
      answer: `No stranded production files were detected across ${plural(folders.folderOrder.length, "folder")}.`,
      provenance: "deterministic",
      bullets: sorted
        .slice(0, 4)
        .map((f) => `${f.path}/ — ${f.cohesionLabel} (${plural(f.modules.length, "file")})`),
      highlights: [],
      actions: [{ kind: "all-files", label: "View all folders →" }],
    };
  }

  // 3. Where does it start / entry points
  if (
    /\b(starts?|starting|begin\w*|entr(?:y|ies)|boot\w*|run\w*|launch\w*|main)\b/.test(q) &&
    !/\bexports?\b/.test(q)
  ) {
    const entries = allModules
      .filter((m) => m.role === "entry-point")
      .sort((a, b) => b.importance - a.importance);
    const list = entries.length
      ? entries
      : allModules.sort((a, b) => b.importance - a.importance).slice(0, 4);
    const first = list[0];
    return {
      question,
      title: `Starting points in ${index.repository}`,
      answer: first
        ? `Execution primarily starts at ${list
            .slice(0, 3)
            .map((m) => m.path)
            .join(", ")}.`
        : "No entry points found.",
      provenance: "deterministic",
      bullets: list.slice(0, 4).map((m) => `${m.path} — ${m.intent}`),
      highlights: list.slice(0, 4).flatMap((m) => [m.group, m.id]),
      actions: first
        ? [
            { kind: "file", targetId: first.id, label: `Explore ${basename(first.path)} logic ↘` },
            {
              kind: "feature",
              targetId: first.id,
              title: basename(first.path),
              label: `Trace ${basename(first.path)} evolution →`,
            },
          ]
        : [],
    };
  }

  // 4. Most important files / main exports / core hubs
  if (/\b(important|core|main export|hubs?|central|key|exports?)\b/.test(q)) {
    const top = [...allModules]
      .filter((m) => m.role !== "test" && m.role !== "benchmark")
      .sort((a, b) => b.importance - a.importance)
      .slice(0, 5);
    const first = top[0];
    return {
      question,
      title: `Most central modules in ${index.repository}`,
      answer: first
        ? `${first.path} (${first.roleLabel}) is the highest-impact module, feeding ${plural(first.fanIn, "file")}.`
        : "No modules indexed.",
      provenance: "deterministic",
      bullets: top.map((m) => `${m.path} (${m.roleLabel}) — feeds ${m.fanIn} files`),
      highlights: top.flatMap((m) => [m.group, m.id]),
      actions: first
        ? [
            { kind: "group", targetId: first.group, label: `Open ${basename(first.group)} →` },
            { kind: "file", targetId: first.id, label: `Inspect ${basename(first.path)} logic ↘` },
          ]
        : [],
    };
  }

  // 5. Feature or file/symbol lookup ("how does X work", "explain X", or raw topic keyword)
  const cleanedTopic = q
    .replace(/^(how\s+does|how\s+do|explain|show\s+me|what\s+does|where\s+is|trace|map)\s+/i, "")
    .replace(/\s+(work|do|live|exist)\??$/i, "")
    .replace(/[?!.]+$/g, "")
    .trim();
  const term = cleanedTopic || q;

  const featureHit =
    features.find((f) => f.title.toLowerCase() === term) ??
    features.find(
      (f) => f.title.toLowerCase().includes(term) || term.includes(f.title.toLowerCase()),
    ) ??
    features.find((f) => f.filePath.toLowerCase().includes(term));

  if (featureHit) {
    const modInfo = intent.modules[featureHit.moduleId];
    return {
      question,
      title: `How "${featureHit.title}" works`,
      answer: `${featureHit.title} (${featureHit.filePath}) is ${featureHit.summary.charAt(0).toLowerCase()}${featureHit.summary.slice(1)}.${modInfo ? ` ${modInfo.intent}` : ""}`,
      provenance: "deterministic",
      bullets: [
        `Destination file: ${featureHit.filePath}`,
        `Upstream inputs: ${plural(featureHit.upstreamCount, "module")} across ${plural(featureHit.folderCount, "folder")}`,
      ],
      highlights: [featureHit.group, featureHit.moduleId],
      actions: [
        {
          kind: "feature",
          targetId: featureHit.moduleId,
          title: featureHit.title,
          label: `Open "${featureHit.title}" evolution →`,
        },
        {
          kind: "file",
          targetId: featureHit.moduleId,
          label: `View ${basename(featureHit.filePath)} logic ↘`,
        },
      ],
    };
  }

  const modHit =
    index.modules.find((m) => basename(m.path).toLowerCase() === term) ??
    index.modules.find((m) => m.path.toLowerCase().includes(term)) ??
    index.modules.find((m) => m.symbols.some((s) => s.name.toLowerCase().includes(term)));

  if (modHit) {
    const info = intent.modules[modHit.id];
    const sym = modHit.symbols.find((s) => s.name.toLowerCase().includes(term));
    return {
      question,
      title: sym ? `${sym.name}() in ${basename(modHit.path)}` : modHit.path,
      answer: info
        ? `${info.roleLabel} in ${modHit.path}. ${info.intent}`
        : `Found matching module ${modHit.path}.`,
      provenance: "deterministic",
      bullets: [
        `Supplies ${plural(info?.fanIn ?? 0, "file")} · uses ${plural(info?.fanOut ?? 0, "file")}`,
        ...(info?.primarySymbols.length ? [`Key symbols: ${info.primarySymbols.join(", ")}`] : []),
      ],
      highlights: [info?.group ?? ".", modHit.id],
      actions: [
        { kind: "file", targetId: modHit.id, label: `Open ${basename(modHit.path)} logic ↘` },
        {
          kind: "feature",
          targetId: modHit.id,
          title: basename(modHit.path),
          label: "Trace how it builds up →",
        },
      ],
    };
  }

  // Fallback: show available platform features clearly (never invent an answer!).
  return {
    question,
    title: `No direct match for "${question}"`,
    answer: `Try asking about one of the ${plural(features.length, "discovered feature")} in ${index.repository}, entry points, most important files, folder health, or recent changes.`,
    provenance: "deterministic",
    bullets: features.slice(0, 4).map((f) => `${f.title} (${f.filePath})`),
    highlights: [],
    actions: features[0]
      ? [
          {
            kind: "feature",
            targetId: features[0].moduleId,
            title: features[0].title,
            label: `Explore "${features[0].title}" →`,
          },
        ]
      : [],
  };
}
