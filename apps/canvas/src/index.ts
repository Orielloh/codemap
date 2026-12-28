import {
  type BlueprintTemplateId,
  discoverPlatformFeatures,
  exportArchitectureMarkdown,
  exportFeatureMarkdown,
  exportLogicMarkdown,
  isTestOrBenchPath,
  type ProductCapabilityMap,
  type ProjectIndex,
} from "@codemap/air";
import { buildPanel } from "./build-view.js";
import {
  clearRevisionCache,
  createBlueprintWorkspace,
  type FileLogicData,
  fileLogic,
  functions,
  load,
  openWorkspace,
  prewarmLightweight,
  type WorkspaceState,
  workspacesQuery,
} from "./data.js";
import { renderFileInternals, renderFunctionLogic, renderWorldMap } from "./deep-views.js";
import { isStaticDemo } from "./demo-adapter.js";
import { type DiveTarget, diagram } from "./diagram.js";
import { diffPanel } from "./diff-view.js";
import { agentDirector, type DirectorStop } from "./director-view.js";
import { button, el, fileButton, get, icon } from "./dom.js";
import { type ExportContext, exportModal, snapshotWorldSvg } from "./export-view.js";
import { featurePanel } from "./feature-view.js";
import {
  basename,
  type FlowDirection,
  type Graph,
  graphOf,
  type Lens,
  matches,
  pageSize,
  project,
} from "./graph.js";
import { guidePanel } from "./guide-view.js";
import { healthPanel } from "./health.js";
import { inspector } from "./inspector.js";
import { isMcpApp } from "./mcp-bridge.js";
import { refactorPanel } from "./refactor-view.js";
import { moduleOf } from "./trace-map.js";
import { tracePanel } from "./trace-panel.js";

for (const node of document.querySelectorAll<HTMLElement>("[data-icon]"))
  node.append(icon(node.dataset["icon"] ?? ""));

type Depth =
  | { readonly level: "world" }
  | { readonly level: "group"; readonly groupKey: string }
  | { readonly level: "file"; readonly groupKey: string; readonly fileId: string }
  | {
      readonly level: "function";
      readonly groupKey: string;
      readonly fileId: string;
      readonly symbolId: string;
    };

let rawIndex: ProjectIndex | undefined;
let graph: Graph | undefined;
let depth: Depth = { level: "world" };
let worldExpanded = false;
let showFolders = true;
let hideTests = true;
let plainEnglish = false;

function buildActiveGraph(index: ProjectIndex): Graph {
  if (!hideTests) return graphOf(index);
  const prod = index.modules.filter((m) => !isTestOrBenchPath(m.path));
  if (prod.length === 0 || prod.length === index.modules.length) return graphOf(index);
  return graphOf({ ...index, modules: prod });
}
let flow: FlowDirection = "provides";
let page = 0,
  list = false,
  lens: Lens = "all";
const logicCache = new Map<string, FileLogicData>();
let logicRequest: AbortController | undefined;

const panel = inspector(
  beginTrace,
  (id) => entries?.has(id) ?? false,
  (fileId) => void openFileDepth(fileId),
  (fileId, symbolId) => void openFunctionDepth(fileId, symbolId),
  (fileId, suggestedFolder) => openRefactor(fileId, suggestedFolder),
  (fromScope, toScope) => {
    if (!graph) return;
    refactor.close();
    guide.close();
    changes.close();
    features.close();
    investigation.close();
    panel.close();
    if (list || depth.level === "file" || depth.level === "function" || worldExpanded) {
      list = false;
      worldExpanded = false;
      depth = { level: "world" };
      page = 0;
      render(true);
    }
    void health.open(graph, { tab: "guardrails", prefill: { from: fromScope, to: toScope } });
  },
);

function currentGroupKey() {
  return depth.level === "world" ? undefined : depth.groupKey;
}

async function fetchFileLogic(model: Graph, fileId: string) {
  const key = `${model.index.revision}:${fileId}`;
  const hit = logicCache.get(key);
  if (hit) return hit;
  logicRequest?.abort();
  const controller = new AbortController();
  logicRequest = controller;
  const data = await fileLogic(model, fileId, controller.signal);
  if (controller.signal.aborted) return undefined;
  logicCache.set(key, data);
  return data;
}

async function openFileDepth(fileId: string) {
  if (!graph) return;
  const owner = graph.owners.get(fileId);
  if (!owner) return;
  build.close();
  refactor.close();
  guide.close();
  changes.close();
  features.close();
  health.close();
  investigation.close();
  panel.close();
  list = false;
  depth = { level: "file", groupKey: owner.key, fileId };
  render(true);
}

async function openFunctionDepth(fileId: string, symbolId: string) {
  if (!graph) return;
  const owner = graph.owners.get(fileId);
  if (!owner) return;
  build.close();
  refactor.close();
  guide.close();
  changes.close();
  features.close();
  health.close();
  investigation.close();
  panel.close();
  list = false;
  depth = { level: "function", groupKey: owner.key, fileId, symbolId };
  render(true);
}

function zoomOutDepth() {
  panel.close();
  if (depth.level === "function") {
    depth = { level: "file", groupKey: depth.groupKey, fileId: depth.fileId };
    render(true);
  } else if (depth.level === "file") {
    depth = { level: "group", groupKey: depth.groupKey };
    page = 0;
    render(true);
  } else if (depth.level === "group") {
    depth = { level: "world" };
    page = 0;
    render(true);
  }
}

function parentDepthLabel(): string | undefined {
  if (!graph) return undefined;
  if (depth.level === "function") {
    const f = graph.files.get(depth.fileId);
    return f ? basename(f.path) : "File";
  }
  if (depth.level === "file") return graph.groups.get(depth.groupKey)?.name ?? "Package";
  if (depth.level === "group") return "Whole codebase";
  return undefined;
}

function handleDive(target: DiveTarget) {
  if (!graph) return;
  if (target.kind === "group") {
    panel.close();
    list = false;
    depth = { level: "group", groupKey: target.id };
    page = 0;
    render(true);
  } else if (target.kind === "file") {
    void openFileDepth(target.id);
  } else if (target.kind === "function") {
    const fileId = moduleOf(target.id);
    if (graph.files.has(fileId)) void openFunctionDepth(fileId, target.id);
  } else if (target.kind === "call") {
    const fileId = moduleOf(target.id);
    if (graph.files.has(fileId)) void openFunctionDepth(fileId, target.id);
  }
}

const canvas = diagram({
  open(node) {
    if (node.file) void openFileDepth(node.file.id);
    else {
      panel.close();
      depth = { level: "group", groupKey: node.group.key };
      page = 0;
      render(true);
    }
  },
  inspect,
  bundle(bundle) {
    if (graph) panel.bundle(graph, bundle.links);
  },
  diveIn: handleDive,
  zoomOut: zoomOutDepth,
  parentLabel: parentDepthLabel,
  simulateMove: (fileId, suggestedFolder) => openRefactor(fileId, suggestedFolder),
});
const refactor = refactorPanel({
  onSpotlight(keys) {
    canvas.spotlight(keys);
  },
  openFeature(moduleId, title) {
    if (!graph) return;
    refactor.close();
    panel.close();
    list = false;
    worldExpanded = false;
    depth = { level: "world" };
    void features.open(graph, { moduleId, title });
  },
  inspectFile(fileId) {
    if (!graph) return;
    const file = graph.files.get(fileId);
    if (file) panel.inspect(graph, file);
  },
});
const build = buildPanel({
  renderCustom(fn, refit = true) {
    canvas.showCustom(fn, refit);
  },
  panToBox(x, y, w, h, s) {
    canvas.panToBox(x, y, w, h, s);
  },
  fit() {
    canvas.fit();
  },
  openFunctionFlowchart(fileId, symbolId) {
    plainEnglish = true;
    void openFunctionDepth(fileId, symbolId);
  },
  inspectCode(fileId) {
    if (!graph) return;
    const file = graph.files.get(fileId);
    if (file) panel.inspect(graph, file);
  },
  onExit() {
    panel.close();
    render(true);
  },
});
get("build").onclick = () => {
  if (!graph) return;
  if (build.active()) {
    build.close(true);
    return;
  }
  refactor.close();
  guide.close();
  changes.close();
  features.close();
  health.close();
  investigation.close();
  panel.close();
  list = false;
  worldExpanded = false;
  depth = { level: "world" };
  renderDepthBar(graph);
  build.open(graph);
};
function openRefactor(fileId: string, targetFolder?: string) {
  if (!graph) return;
  build.close();
  guide.close();
  changes.close();
  features.close();
  health.close();
  investigation.close();
  panel.close();
  if (list || depth.level === "file" || depth.level === "function" || worldExpanded) {
    list = false;
    worldExpanded = false;
    depth = { level: "world" };
    page = 0;
    render(true);
  }
  refactor.open(graph, {
    moduleId: fileId,
    ...(targetFolder ? { targetFolder } : {}),
  });
}
const features = featurePanel({
  renderCustom(fn, refit = true) {
    canvas.showCustom(fn, refit);
  },
  panToBox(x, y, w, h, s) {
    canvas.panToBox(x, y, w, h, s);
  },
  fit() {
    canvas.fit();
  },
  openFileLogic(fileId) {
    features.close();
    void openFileDepth(fileId);
  },
  inspectCode(fileId) {
    if (!graph) return;
    const file = graph.files.get(fileId);
    if (file) panel.inspect(graph, file);
  },
  onExit() {
    panel.close();
    render(true);
  },
});
const changes = diffPanel({
  onOverlay(overlay) {
    canvas.diffOverlay(overlay);
  },
  focusModule(moduleId, groupKey) {
    if (!graph) return;
    const grp = graph.groups.get(groupKey);
    if (grp && (depth.level !== "group" || depth.groupKey !== groupKey)) {
      list = false;
      worldExpanded = false;
      depth = { level: "group", groupKey };
      page = Math.max(0, Math.floor(grp.files.findIndex((f) => f.id === moduleId) / pageSize));
      render(true);
    }
    const file = graph.files.get(moduleId);
    if (file) {
      panel.inspect(graph, file);
      const card = document.querySelector<HTMLElement>(`.node[data-id="${CSS.escape(moduleId)}"]`);
      if (card) {
        const x = Number.parseFloat(card.style.left) || 0;
        const y = Number.parseFloat(card.style.top) || 0;
        canvas.panToBox(x, y, card.offsetWidth || 240, card.offsetHeight || 110, 0.92);
      }
    }
  },
  openFeature(moduleId, title) {
    if (!graph) return;
    changes.close();
    panel.close();
    list = false;
    worldExpanded = false;
    depth = { level: "world" };
    void features.open(graph, { moduleId, title });
  },
  currentFlow: () => flow,
});
const guide = guidePanel({
  onSpotlight(keys) {
    canvas.spotlight(keys);
  },
  runAction(action) {
    if (!graph) return;
    if (action.kind === "overview") {
      list = false;
      worldExpanded = false;
      depth = { level: "world" };
      page = 0;
      render(true);
    } else if (action.kind === "group" && action.targetId && graph.groups.has(action.targetId)) {
      list = false;
      worldExpanded = false;
      depth = { level: "group", groupKey: action.targetId };
      page = 0;
      render(true);
    } else if (action.kind === "file" && action.targetId && graph.files.has(action.targetId)) {
      plainEnglish = true;
      void openFileDepth(action.targetId);
    } else if (action.kind === "feature" && action.targetId) {
      guide.close();
      panel.close();
      list = false;
      worldExpanded = false;
      depth = { level: "world" };
      void features.open(graph, {
        moduleId: action.targetId,
        ...(action.title ? { title: action.title } : {}),
      });
    } else if (action.kind === "changes") {
      guide.close();
      panel.close();
      list = false;
      worldExpanded = false;
      depth = { level: "world" };
      page = 0;
      render(true);
      void changes.open(graph);
    } else if (action.kind === "all-files") {
      list = false;
      depth = { level: "world" };
      worldExpanded = true;
      render(true);
    }
  },
});
get("guide").onclick = () => {
  if (!graph) return;
  if (guide.active()) {
    guide.close();
    return;
  }
  const restoreWorld = features.active() || build.active();
  build.close();
  refactor.close();
  changes.close();
  features.close();
  health.close();
  investigation.close();
  panel.close();
  if (
    restoreWorld ||
    list ||
    depth.level === "file" ||
    depth.level === "function" ||
    worldExpanded
  ) {
    list = false;
    worldExpanded = false;
    depth = { level: "world" };
    page = 0;
    render(true);
  }
  guide.open(graph);
};
get("changes").onclick = () => {
  if (!graph) return;
  if (changes.active()) {
    changes.close();
    return;
  }
  const restoreWorld = features.active() || build.active();
  build.close();
  refactor.close();
  guide.close();
  features.close();
  health.close();
  investigation.close();
  panel.close();
  if (
    restoreWorld ||
    list ||
    depth.level === "file" ||
    depth.level === "function" ||
    worldExpanded
  ) {
    list = false;
    worldExpanded = false;
    depth = { level: "world" };
    page = 0;
    render(true);
  }
  void changes.open(graph);
};
get("features").onclick = () => {
  if (!graph) return;
  if (features.active()) {
    features.close(true);
    return;
  }
  build.close();
  refactor.close();
  guide.close();
  changes.close();
  health.close();
  investigation.close();
  panel.close();
  list = false;
  worldExpanded = false;
  depth = { level: "world" };
  void features.open(graph);
};
const investigation = tracePanel((selection) => {
  if (selection) {
    const { model, active } = selection;
    const file = moduleOf(active.symbol);
    const owner = model.owners.get(file);
    const focusKey = currentGroupKey();
    const group = focusKey && model.groups.get(focusKey);
    if (depth.level === "file" || depth.level === "function" || worldExpanded) {
      worldExpanded = false;
      depth = { level: "world" };
      render(true);
    }
    if (owner) {
      const position =
        group === owner
          ? owner.files.findIndex((f) => f.id === file)
          : [...model.groups.values()].indexOf(owner);
      const next = Math.floor(position / pageSize);
      if ((group && group !== owner) || next !== page) {
        if (group !== owner) depth = { level: "world" };
        page = next;
        render(true);
      }
    }
  }
  canvas.highlight(selection);
});
const health = healthPanel(
  panel,
  beginTrace,
  (review) => {
    if (graph && review) {
      if (depth.level === "file" || depth.level === "function" || worldExpanded) {
        worldExpanded = false;
        depth = { level: "world" };
        render(true);
      }
      const first = review.finding.modules[0];
      const owner = first && graph.owners.get(first);
      const focusKey = currentGroupKey();
      if (owner) {
        const detail =
          focusKey === owner.key &&
          review.finding.modules.every((id) => graph?.owners.get(id) === owner);
        const position = detail
          ? owner.files.findIndex((file) => file.id === first)
          : [...graph.groups.values()].indexOf(owner);
        const next = Math.floor(position / pageSize);
        if ((focusKey && !detail) || page !== next) {
          if (!detail) depth = { level: "world" };
          page = next;
          render(true);
        }
      }
    }
    canvas.review(review?.participants.size ? review : undefined);
  },
  (overlay) => {
    canvas.guardrailOverlay(overlay);
  },
  () => flow,
);
get("health").onclick = () => {
  if (!graph) return;
  if (health.active()) {
    health.close();
    return;
  }
  const restoreWorld = features.active() || build.active();
  build.close();
  refactor.close();
  guide.close();
  changes.close();
  features.close();
  investigation.close();
  panel.close();
  if (
    restoreWorld ||
    list ||
    depth.level === "file" ||
    depth.level === "function" ||
    worldExpanded
  ) {
    list = false;
    worldExpanded = false;
    depth = { level: "world" };
    page = 0;
    render(true);
  }
  void health.open(graph);
};
function beginTrace(entry: string) {
  if (!graph) return;
  const restoreWorld = features.active() || build.active();
  build.close();
  refactor.close();
  guide.close();
  changes.close();
  features.close();
  health.close();
  panel.close();
  if (
    restoreWorld ||
    list ||
    depth.level === "file" ||
    depth.level === "function" ||
    worldExpanded
  ) {
    list = false;
    worldExpanded = false;
    depth = { level: "world" };
    page = 0;
    render(true);
  }
  void investigation.start(graph, { entry, direction: "forward" });
}
function inspect(id: string, symbol?: string) {
  if (health.active()) {
    health.inspect(id, symbol);
    return;
  }
  if (investigation.active()) {
    investigation.inspect(id, symbol);
    return;
  }
  const file = graph?.files.get(id);
  if (graph && file) {
    if (matchMedia("(max-width:800px)").matches) get("explorer").classList.remove("open");
    panel.inspect(graph, file, symbol);
  }
}

function tree(model: Graph) {
  const tree = get("tree");
  const opened = new Set([...tree.querySelectorAll("details[open]")].map((d) => d.id));
  const fresh = !tree.children.length;
  tree.replaceChildren();
  const dirs = new Map<string, HTMLElement>();
  function folder(name: string, key: string, parent: HTMLElement, expand: boolean) {
    const details = el("details");
    details.id = `dir:${key}`;
    details.open = fresh ? expand : opened.has(details.id);
    const header = el("summary");
    header.append(icon("right"), icon("folder"), el("span", "label", name));
    details.append(header);
    parent.append(details);
    return details;
  }
  for (const group of model.groups.values()) {
    const prefix = group.key.split("/").slice(0, -1).join("/");
    let parent = tree;
    if (prefix) {
      parent = dirs.get(prefix) ?? folder(prefix, prefix, tree, true);
      dirs.set(prefix, parent);
    }
    const dir = folder(
      group.name,
      group.key,
      parent,
      group.files.length < 5 || prefix === "packages",
    );
    let shown = 0;
    const more = button("Show more", append, "link");
    function append() {
      more.remove();
      for (const file of group.files.slice(shown, shown + 50)) {
        const b = fileButton(basename(file.path), () => inspect(file.id));
        b.dataset["id"] = file.id;
        b.title = file.path;
        dir.append(b);
      }
      shown += 50;
      if (shown < group.files.length) dir.append(more);
    }
    dir.ontoggle = () => {
      if (dir.open && !shown) append();
    };
    if (dir.open) append();
  }
}
function renderDepthBar(model: Graph) {
  const bar = get("depth-bar");
  const showBar = depth.level !== "world" || worldExpanded;
  bar.hidden = !showBar || list;
  if (bar.hidden) return;
  const items: HTMLElement[] = [];
  const stepUp = () => {
    if (depth.level === "function") {
      void openFileDepth(depth.fileId);
    } else if (depth.level === "file") {
      const key = depth.groupKey;
      panel.close();
      depth = { level: "group", groupKey: key };
      page = 0;
      render(true);
    } else {
      overview();
    }
  };
  items.push(button("← Back", stepUp, "crumb-back"));
  const addCrumb = (label: string, onClick: () => void, current: boolean) => {
    if (items.length > 1) items.push(el("span", "crumb-sep", "›"));
    const b = button(label, onClick, current ? "crumb current" : "crumb");
    if (current) b.setAttribute("aria-current", "page");
    items.push(b);
  };
  addCrumb("World", overview, depth.level === "world");
  if (depth.level !== "world") {
    const groupName = model.groups.get(depth.groupKey)?.name ?? depth.groupKey;
    const key = depth.groupKey;
    addCrumb(
      groupName,
      () => {
        panel.close();
        depth = { level: "group", groupKey: key };
        page = 0;
        render(true);
      },
      depth.level === "group",
    );
  }
  if (depth.level === "file" || depth.level === "function") {
    const file = model.files.get(depth.fileId);
    const fileId = depth.fileId;
    addCrumb(
      file ? basename(file.path) : fileId,
      () => void openFileDepth(fileId),
      depth.level === "file",
    );
  }
  if (depth.level === "function") {
    const sym = model.symbols.get(depth.symbolId)?.symbol.name ?? depth.symbolId;
    addCrumb(`${sym}()`, () => {}, true);
  }
  bar.replaceChildren(...items);
}

function render(refit: boolean): void {
  if (!graph) return;
  const model = graph;
  const focusKey = currentGroupKey();
  const group = focusKey ? model.groups.get(focusKey) : undefined;
  if (depth.level !== "world" && !group) depth = { level: "world" };
  const pages = get("pages"),
    back = get("back"),
    rows = get("rows"),
    expandBtn = get("world-expand"),
    folderBtn = get("folder-toggle"),
    flowBtn = get("flow-dir"),
    plainBtn = get("plain-english");
  back.hidden = true;
  expandBtn.hidden = list || depth.level !== "world";
  expandBtn.setAttribute("aria-pressed", String(worldExpanded));
  folderBtn.hidden = list || worldExpanded || depth.level === "file" || depth.level === "function";
  folderBtn.setAttribute("aria-pressed", String(showFolders));
  flowBtn.hidden = depth.level === "file" || depth.level === "function";
  flowBtn.setAttribute("aria-pressed", String(flow === "depends"));
  plainBtn.hidden = list || (depth.level !== "file" && depth.level !== "function");
  plainBtn.setAttribute("aria-pressed", String(plainEnglish));
  get("flow-dir-label").textContent = flow === "provides" ? "Provides →" : "Depends →";
  flowBtn.title =
    flow === "provides"
      ? "Arrows show what supplies code into what (Provider → Importer). Click to flip."
      : "Arrows follow import statements (Importer → Provider). Click to flip.";
  renderDepthBar(model);
  rows.hidden = !list;
  get("workspace").classList.toggle("listing", list);
  get("map").setAttribute("aria-pressed", String(!list));
  get("list").setAttribute("aria-pressed", String(list));
  let count = 1;
  if (list) {
    const links = model.links.filter(
      (l) => (!group || model.owners.get(l.from.id) === group) && matches(l, lens),
    );
    count = Math.ceil(links.length / 60);
    if (page >= count) page = 0;
    rows.scrollTop = 0;
    rows.replaceChildren(el("h3", "", `${links.length} ${links.length === 1 ? "link" : "links"}`));
    for (const link of links.slice(page * 60, page * 60 + 60)) {
      const left =
        flow === "provides" ? (link.to?.path ?? link.declaration.specifier) : link.from.path;
      const right =
        flow === "provides" ? link.from.path : (link.to?.path ?? link.declaration.specifier);
      const b = button(left, () => panel.bundle(model, [link]), "listrow");
      b.append(
        el(
          "small",
          "",
          flow === "provides"
            ? link.declaration.kind === "re-export"
              ? "re-exported"
              : "provides"
            : link.declaration.kind === "re-export"
              ? "re-export"
              : "import",
        ),
        icon("arrow"),
        el("span", "label", right),
      );
      rows.append(b);
    }
    if (!links.length) rows.append(el("p", "", "No links match this filter."));
  } else if (depth.level === "world" && worldExpanded) {
    canvas.showCustom(
      (worldEl) =>
        renderWorldMap(
          worldEl,
          model,
          {
            enterGroup(key) {
              panel.close();
              depth = { level: "group", groupKey: key };
              page = 0;
              render(true);
            },
            enterFile(fileId) {
              void openFileDepth(fileId);
            },
            inspectFile(fileId) {
              inspect(fileId);
            },
            simulateMove(fileId, suggestedFolder) {
              openRefactor(fileId, suggestedFolder);
            },
          },
          flow,
        ),
      refit,
    );
  } else if (depth.level === "file" || depth.level === "function") {
    const targetDepth = depth;
    const file = model.files.get(targetDepth.fileId);
    if (!file) {
      depth = { level: "world" };
      render(true);
      return;
    }
    const showLoaded = (data: FileLogicData) => {
      if (graph !== model) return;
      if (
        depth.level !== targetDepth.level ||
        depth.fileId !== targetDepth.fileId ||
        (depth.level === "function" &&
          targetDepth.level === "function" &&
          depth.symbolId !== targetDepth.symbolId)
      )
        return;
      if (targetDepth.level === "file") {
        canvas.showCustom(
          (worldEl) =>
            renderFileInternals(
              worldEl,
              file,
              data,
              {
                enterFunction(symbolId) {
                  void openFunctionDepth(file.id, symbolId);
                },
                jumpToSymbol(modId, symbolId) {
                  void openFunctionDepth(modId, symbolId);
                },
                viewCode(mod, range) {
                  void panel.code(model, mod, range);
                },
              },
              plainEnglish,
            ),
          refit,
        );
      } else {
        const fn = data.functions.find((f) => f.id === targetDepth.symbolId);
        if (!fn) {
          depth = { level: "file", groupKey: targetDepth.groupKey, fileId: targetDepth.fileId };
          render(true);
          return;
        }
        canvas.showCustom(
          (worldEl) =>
            renderFunctionLogic(
              worldEl,
              fn,
              {
                selectNode(logicNode) {
                  void panel.code(model, file, logicNode.range);
                },
                diveCall(targetSymbolId) {
                  const calleeFile = moduleOf(targetSymbolId);
                  if (model.files.has(calleeFile)) {
                    void openFunctionDepth(calleeFile, targetSymbolId);
                  }
                },
              },
              plainEnglish,
            ),
          refit,
          true,
        );
      }
    };
    const cached = logicCache.get(`${model.index.revision}:${file.id}`);
    if (cached) {
      showLoaded(cached);
    } else {
      message.hidden = false;
      message.textContent = `Loading ${basename(file.path)} logic…`;
      void fetchFileLogic(model, file.id)
        .then((data) => {
          message.hidden = true;
          if (data) showLoaded(data);
        })
        .catch((error) => {
          message.hidden = false;
          message.textContent =
            error instanceof Error ? error.message : "Could not load file logic.";
        });
    }
  } else {
    count = Math.ceil((group?.files.length ?? model.groups.size) / pageSize);
    if (page >= count) page = 0;
    canvas.show(project(model, group, page, flow), refit, {
      graph: model,
      intent: model.intent,
      flow,
      showFolders,
    });
  }
  pages.hidden = count <= 1;
  const prev = button(
    "",
    () => {
      page--;
      render(true);
    },
    "",
    "back",
  );
  const next = button(
    "",
    () => {
      page++;
      render(true);
    },
    "",
    "arrow",
  );
  prev.disabled = page === 0;
  next.disabled = page >= count - 1;
  prev.setAttribute("aria-label", "Previous page");
  next.setAttribute("aria-label", "Next page");
  pages.replaceChildren(prev, `${page + 1} / ${count}`, next);
}
function overview() {
  depth = { level: "world" };
  page = 0;
  panel.close();
  render(true);
}
get("back").onclick = overview;
get("world-expand").onclick = () => {
  worldExpanded = !worldExpanded;
  panel.close();
  render(true);
};
get("folder-toggle").onclick = () => {
  showFolders = !showFolders;
  render(true);
};
get("flow-dir").onclick = () => {
  flow = flow === "provides" ? "depends" : "provides";
  panel.close();
  render(true);
  if (changes.active()) changes.refreshOverlay();
  if (health.active()) health.refreshGuardrails();
};
get("plain-english").onclick = () => {
  plainEnglish = !plainEnglish;
  render(false);
};
get("map").onclick = () => {
  list = false;
  page = 0;
  render(true);
};
get("list").onclick = () => {
  list = true;
  page = 0;
  render(false);
};
get("lens").onchange = (e) => {
  if (!(e.target instanceof HTMLSelectElement)) return;
  const value = e.target.value;
  if (value === "all" || value === "imports" || value === "exports" || value === "types") {
    lens = value;
    canvas.filter(lens);
    if (list) {
      page = 0;
      render(false);
    }
  }
};
get("collapse").onclick = () => {
  const folders = get("tree").querySelectorAll("details");
  const expand = ![...folders].some((f) => f.open);
  for (const folder of folders) folder.open = expand;
  get("collapse").title = expand ? "Collapse all" : "Expand all";
  get("collapse").setAttribute("aria-label", get("collapse").title);
};
get("hide").onclick = () => {
  get("explorer").classList.remove("open");
  get("explorer").classList.add("hidden");
};
get("show").onclick = () => {
  get("explorer").classList.remove("hidden");
  get("explorer").classList.add("open");
};

const palette = document.querySelector("dialog#palette");
const query = document.querySelector("input#query");
const shortcuts = document.querySelector("dialog#shortcuts");
const repoModal = document.querySelector("dialog#repo-modal");
const repoTarget = document.querySelector("input#repo-target");
const repoOpen = get("repo-open");
const repoStatus = get("repo-status");
const repoRecent = get("repo-recent");
let workspaceState: WorkspaceState | undefined;
let switchReq: AbortController | undefined;

function renderStackPills(state?: WorkspaceState) {
  const host = get("stack-pills");
  host.replaceChildren();
  const list = state?.frameworks.length ? state.frameworks : (graph?.intent.frameworks ?? []);
  const shown = list.filter((f) => f.kind !== "language" || list.length <= 2).slice(0, 3);
  for (const fw of shown) {
    host.append(el("span", `stack-pill kind-${fw.kind}`, fw.label));
  }
}

function renderRecentRepos(state: WorkspaceState) {
  repoRecent.replaceChildren();
  if (!state.recent.length) return;
  repoRecent.append(el("h3", "repo-recent-head", "Recent repositories"));
  for (const item of state.recent) {
    const isCurrent = item.rootDir.toLowerCase() === state.active.rootDir.toLowerCase();
    const row = el("button", `repo-recent-row${isCurrent ? " current" : ""}`);
    row.type = "button";
    const top = el("div", "repo-recent-top");
    top.append(
      el("span", "repo-recent-name", item.name),
      el("span", `repo-source-pill ${item.source}`, item.source === "github" ? "GitHub" : "Local"),
      ...(isCurrent ? [el("span", "repo-active-tag", "Active")] : []),
    );
    row.append(top, el("div", "repo-recent-path", item.displayTarget));
    row.onclick = () => {
      if (isCurrent) {
        if (repoModal instanceof HTMLDialogElement) repoModal.close();
        return;
      }
      void switchToTarget(item.rootDir);
    };
    repoRecent.append(row);
  }
}

async function refreshWorkspaceMeta() {
  try {
    workspaceState = await workspacesQuery(new AbortController().signal);
    renderStackPills(workspaceState);
    if (repoModal instanceof HTMLDialogElement && repoModal.open) {
      renderRecentRepos(workspaceState);
    }
  } catch {
    renderStackPills();
  }
}

async function switchToTarget(target: string) {
  const trimmed = target.trim();
  if (!trimmed) return;
  switchReq?.abort();
  const controller = new AbortController();
  switchReq = controller;
  repoOpen.setAttribute("disabled", "true");
  repoStatus.textContent = /^https:\/\/github\.com\//i.test(trimmed)
    ? "Cloning and indexing GitHub repository…"
    : "Opening and indexing repository…";
  try {
    const next = await openWorkspace(trimmed, controller.signal);
    if (controller.signal.aborted) return;
    workspaceState = next;
    renderRecentRepos(next);
    renderStackPills(next);
    repoStatus.textContent = `Opened ${next.active.name}.`;
    if (repoModal instanceof HTMLDialogElement) repoModal.close();
    depth = { level: "world" };
    worldExpanded = false;
    page = 0;
    graph = undefined;
    await update(true);
  } catch (error) {
    if (controller.signal.aborted) return;
    repoStatus.textContent =
      error instanceof Error ? error.message : "Could not open that repository.";
  } finally {
    repoOpen.removeAttribute("disabled");
  }
}

const bpNewTarget = get("bp-new-target");
const bpNewTemplate = get("bp-new-template");
const bpNewCreate = get("bp-new-create");

async function startNewBlueprintWorkspace() {
  if (!(bpNewTarget instanceof HTMLInputElement)) return;
  const target = bpNewTarget.value.trim();
  if (!target) {
    repoStatus.textContent = "Enter a local folder path for the new blank architecture.";
    bpNewTarget.focus();
    return;
  }
  const tplRaw = bpNewTemplate instanceof HTMLSelectElement ? bpNewTemplate.value : "blank";
  const template: BlueprintTemplateId =
    tplRaw === "fullstack" || tplRaw === "cli-engine" ? tplRaw : "blank";
  switchReq?.abort();
  const controller = new AbortController();
  switchReq = controller;
  bpNewCreate.setAttribute("disabled", "true");
  repoStatus.textContent = "Creating greenfield blueprint workspace…";
  try {
    const next = await createBlueprintWorkspace(target, undefined, template, controller.signal);
    if (controller.signal.aborted) return;
    workspaceState = next;
    renderRecentRepos(next);
    renderStackPills(next);
    if (repoModal instanceof HTMLDialogElement) repoModal.close();
    depth = { level: "world" };
    worldExpanded = false;
    page = 0;
    graph = undefined;
    await update(true);
    if (graph) build.open(graph, "blueprint");
  } catch (error) {
    if (controller.signal.aborted) return;
    repoStatus.textContent =
      error instanceof Error ? error.message : "Could not create blueprint workspace.";
  } finally {
    bpNewCreate.removeAttribute("disabled");
  }
}

bpNewCreate.onclick = () => void startNewBlueprintWorkspace();
if (bpNewTarget instanceof HTMLInputElement) {
  bpNewTarget.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void startNewBlueprintWorkspace();
    }
  };
}

get("repository").onclick = () => {
  if (!(repoModal instanceof HTMLDialogElement)) return;
  repoStatus.textContent = workspaceState ? `Current: ${workspaceState.active.displayTarget}` : "";
  if (repoTarget instanceof HTMLInputElement) repoTarget.value = "";
  if (bpNewTarget instanceof HTMLInputElement) bpNewTarget.value = "";
  if (workspaceState) renderRecentRepos(workspaceState);
  repoModal.showModal();
  if (repoTarget instanceof HTMLInputElement) repoTarget.focus();
  void refreshWorkspaceMeta();
};
repoOpen.onclick = () => {
  if (repoTarget instanceof HTMLInputElement) void switchToTarget(repoTarget.value);
};
if (repoTarget instanceof HTMLInputElement) {
  repoTarget.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void switchToTarget(repoTarget.value);
    }
  };
}
let tracing = false;
let entries: Set<string> | undefined;
let lookup: AbortController | undefined;
async function loadEntries(model: Graph) {
  lookup?.abort();
  const controller = new AbortController();
  lookup = controller;
  try {
    const ids = await functions(model, controller.signal);
    if (controller.signal.aborted) return;
    entries = ids;
    get("trace").title = "Trace a function";
    if (tracing && palette instanceof HTMLDialogElement && palette.open) search();
  } catch (error) {
    if (controller.signal.aborted) return;
    const reason = error instanceof Error ? error.message : "Entries unavailable.";
    get("trace").title = reason;
    if (tracing) get("results").textContent = reason;
  } finally {
    if (lookup === controller) lookup = undefined;
  }
}
function search() {
  if (!graph || !(query instanceof HTMLInputElement) || !(palette instanceof HTMLDialogElement))
    return;
  const term = query.value.trim().toLowerCase();
  const results = get("results");
  results.replaceChildren();
  if (tracing && !entries) {
    results.append(el("p", "", "Finding functions…"));
    return;
  }
  for (const file of graph.files.values()) {
    const go = (id?: string) => {
      palette.close();
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      if (tracing && id) {
        beginTrace(id);
        return;
      }
      inspect(file.id, id);
    };
    if (!tracing && file.path.toLowerCase().includes(term))
      results.append(fileButton(file.path, () => go()));
    if (term || tracing)
      for (const s of file.symbols) {
        if (tracing && !entries?.has(s.id)) continue;
        if (
          s.name.toLowerCase().includes(term) ||
          (tracing && file.path.toLowerCase().includes(term))
        )
          results.append(button(`${s.name}  ·  ${file.path}`, () => go(s.id), "link", "code"));
        if (results.children.length >= 60) break;
      }
    if (results.children.length >= 60) {
      results.append(el("p", "", "Refine your search for more results."));
      break;
    }
  }
  if (!results.childElementCount) results.append(el("p", "", "No matching modules or symbols."));
}
function openPalette(forTrace: boolean) {
  tracing = forTrace;
  if (query instanceof HTMLInputElement && palette instanceof HTMLDialogElement) {
    query.placeholder = tracing ? "Pick a function to trace" : "Search files, functions, or types";
    query.setAttribute("aria-label", query.placeholder);
    query.value = "";
    search();
    palette.showModal();
    query.focus();
    if (tracing && graph && !entries && !lookup) void loadEntries(graph);
  }
}
get("search").onclick = () => openPalette(investigation.active());
get("entry").onclick = get("trace").onclick = () => openPalette(true);
get("help").onclick = () => {
  if (shortcuts instanceof HTMLDialogElement) shortcuts.showModal();
};
const exporter = exportModal((): ExportContext | undefined => {
  if (!graph) return undefined;
  const model = graph;
  const repoSlug = model.index.repository.replace(/[^a-z0-9_-]+/gi, "-").toLowerCase();
  const worldEl = get("world");

  // 1. Feature Evolution view
  const evo = features.active() ? features.currentEvolution() : undefined;
  if (evo) {
    const featSlug = evo.title.replace(/[^a-z0-9_-]+/gi, "-").toLowerCase();
    return {
      viewLabel: `Feature Evolution: ${evo.title}`,
      slug: `${repoSlug}-feature-${featSlug}`,
      markdown: exportFeatureMarkdown(evo),
      svg: () => snapshotWorldSvg(worldEl, `Feature Map — ${evo.title}`, evo.summary, true),
    };
  }

  // 2. Level 4 Function Logic Flowchart
  const curDepth = depth;
  if (curDepth.level === "function") {
    const file = model.files.get(curDepth.fileId);
    const cached = logicCache.get(`${model.index.revision}:${curDepth.fileId}`);
    const fn = cached?.functions.find((f) => f.id === curDepth.symbolId);
    if (file && fn) {
      return {
        viewLabel: `Logic Flowchart: ${fn.name}()${plainEnglish ? " · Plain English" : ""}`,
        slug: `${repoSlug}-logic-${fn.name.toLowerCase()}`,
        markdown: exportLogicMarkdown(fn.name, file.path, fn.diagram, plainEnglish),
        svg: () =>
          snapshotWorldSvg(
            worldEl,
            `${fn.name}() — Logic Flowchart`,
            `${file.path}${plainEnglish ? " · Plain English mode" : ""}`,
            false,
          ),
      };
    }
  }

  // 3. Changes Diff mode (PR Architecture Brief!)
  const activeDiff = changes.active() ? changes.currentDiff() : undefined;
  const feats = discoverPlatformFeatures(model.index, model.intent);
  if (activeDiff) {
    return {
      viewLabel: `PR Architecture Diff: ${activeDiff.baseLabel} → ${activeDiff.currentLabel}`,
      slug: `${repoSlug}-diff`,
      markdown: exportArchitectureMarkdown(
        model.index,
        model.intent,
        model.folders,
        feats,
        activeDiff,
      ),
      svg: () =>
        snapshotWorldSvg(
          worldEl,
          `${model.index.repository} — Architectural Changes`,
          `${activeDiff.baseLabel} → ${activeDiff.currentLabel} · ${activeDiff.summary}`,
          false,
        ),
    };
  }

  // 4. World / Folder / File Internals Map
  const areaLabel =
    depth.level === "group"
      ? `Area: ${model.groups.get(depth.groupKey)?.name ?? depth.groupKey}`
      : depth.level === "file"
        ? `File Internals: ${basename(model.files.get(depth.fileId)?.path ?? depth.fileId)}`
        : worldExpanded
          ? "All Files World Map"
          : "World Architecture Map";
  return {
    viewLabel: `${model.index.repository} — ${areaLabel}`,
    slug: `${repoSlug}-architecture`,
    markdown: exportArchitectureMarkdown(model.index, model.intent, model.folders, feats),
    svg: () =>
      snapshotWorldSvg(
        worldEl,
        `${model.index.repository} — ${areaLabel}`,
        `${model.index.modules.length} files · ${model.folders.folderOrder.length} folders`,
        false,
      ),
  };
});
get("export").onclick = () => exporter.open();
if (query instanceof HTMLInputElement) {
  query.oninput = search;
  query.onkeydown = (e) => {
    const items = [...document.querySelectorAll<HTMLButtonElement>("#results button")];
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const first = items[0];
      if (first) queueMicrotask(() => first.click());
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      items[0]?.focus();
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      items.at(-1)?.focus();
    }
  };
  get("results").onkeydown = (e) => {
    const items = [...document.querySelectorAll<HTMLButtonElement>("#results button")];
    const current =
      document.activeElement instanceof HTMLButtonElement
        ? items.indexOf(document.activeElement)
        : -1;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      (items[current + 1] ?? query).focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      (current <= 0 ? query : items[current - 1])?.focus();
    }
  };
}
for (const d of document.querySelectorAll("dialog"))
  d.onclick = (e) => {
    if (e.target === d) d.close();
  };
document.onkeydown = (e) => {
  if (document.querySelector("dialog[open]")) return;
  if ((e.ctrlKey || e.metaKey) && e.key === "k") {
    e.preventDefault();
    get("search").click();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.target instanceof HTMLSelectElement) return;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
    if (e.key === "Escape") e.target.blur();
    return;
  }
  if (e.key === "Escape") {
    if (!get("inspector").hidden) panel.close();
    else if (build.active()) build.close(true);
    else if (refactor.active()) refactor.close();
    else if (guide.active()) guide.close();
    else if (changes.active()) changes.close();
    else if (features.active()) features.close(true);
    else if (investigation.active()) investigation.close();
    else if (health.active()) health.close();
    else if (depth.level !== "world") zoomOutDepth();
  } else if (e.key.toLowerCase() === "f") canvas.fit();
  else if (e.key === "+" || e.key === "=") get("in").click();
  else if (e.key === "-") get("out").click();
};

let active: AbortController | undefined;
const message = get("message"),
  status = get("status"),
  refresh = get("refresh");
async function update(force = false) {
  if (active) return;
  const request = new AbortController();
  active = request;
  if (force || !graph) {
    status.textContent = "Indexing";
    status.className = "";
    refresh.classList.add("busy");
  }
  refresh.title = "Cancel refresh";
  refresh.setAttribute("aria-label", refresh.title);
  try {
    const index = await load(graph?.index.revision ?? "", force, request.signal);
    if (index) {
      const initial = !graph;
      const wasBuild = build.active();
      const wasBuildTab = build.activeTab();
      const wasRefactor = refactor.active();
      const wasGuide = guide.active();
      const wasChanges = changes.active();
      const wasFeatures = features.active();
      const priorStory = wasFeatures ? features.currentStory() : undefined;
      const wasHealth = health.active();
      const priorTrace = investigation.active() ? investigation.current() : undefined;
      const priorInspected =
        !wasHealth &&
        !priorTrace &&
        !wasFeatures &&
        !wasChanges &&
        !wasGuide &&
        !wasRefactor &&
        !wasBuild
          ? panel.current()
          : undefined;
      lookup?.abort();
      logicRequest?.abort();
      logicCache.clear();
      features.clearCache();
      entries = undefined;
      build.close();
      refactor.clear();
      refactor.close();
      guide.close();
      changes.close();
      features.close();
      investigation.close();
      health.close();
      get("export").removeAttribute("disabled");
      get("build").removeAttribute("disabled");
      get("guide").removeAttribute("disabled");
      get("changes").removeAttribute("disabled");
      get("features").removeAttribute("disabled");
      get("health").removeAttribute("disabled");
      if (tracing && palette instanceof HTMLDialogElement) palette.close();
      get("trace").removeAttribute("disabled");
      panel.close();
      rawIndex = index;
      const testCount = index.modules.filter((m) => isTestOrBenchPath(m.path)).length;
      const hideTestsBtn = document.getElementById("hide-tests");
      if (hideTestsBtn) {
        hideTestsBtn.hidden = testCount === 0;
        hideTestsBtn.setAttribute("aria-pressed", String(hideTests));
        const labelSpan = hideTestsBtn.querySelector("span");
        if (labelSpan) {
          labelSpan.textContent = hideTests
            ? `Tests hidden (${testCount})`
            : `Showing tests (${testCount})`;
        }
      }
      graph = buildActiveGraph(index);
      void loadEntries(graph);
      get("repo").textContent = index.repository;
      renderStackPills(workspaceState);
      void refreshWorkspaceMeta();
      get("revision").textContent = "";
      get("revision").title = index.revision;
      const symbols = graph.symbols.size;
      const external = graph.links.filter(
        (l) => !l.to && !l.declaration.specifier.startsWith("."),
      ).length;
      const missing = graph.links.filter(
        (l) => !l.to && l.declaration.specifier.startsWith("."),
      ).length;
      const modules = index.modules.length;
      const links = graph.links.length;
      get("stats").textContent = [
        `${modules} ${modules === 1 ? "file" : "files"}`,
        `${symbols} ${symbols === 1 ? "symbol" : "symbols"}`,
        `${links} ${links === 1 ? "link" : "links"}`,
        ...(external ? [`${external} external`] : []),
        ...(missing ? [`${missing} missing`] : []),
      ].join("   ·   ");
      tree(graph);
      if (palette instanceof HTMLDialogElement && palette.open) search();
      render(initial);
      if (pendingDirectorStory && pendingDirectorStory.repository === index.repository) {
        const storyToOpen = pendingDirectorStory;
        pendingDirectorStory = undefined;
        features.openStory(graph, storyToOpen);
      } else if (pendingDirectorStop) {
        const stopToRun = pendingDirectorStop;
        pendingDirectorStop = undefined;
        executeDirectorStop(stopToRun);
      } else if (wasBuild) {
        build.open(graph, wasBuildTab);
      } else if (index.modules.length === 0) {
        build.open(graph, "blueprint");
      } else if (wasRefactor) {
        refactor.open(graph);
      } else if (wasGuide) {
        guide.open(graph);
      } else if (wasChanges) {
        void changes.open(graph);
      } else if (priorStory && priorStory.repository === index.repository) {
        features.openStory(graph, priorStory);
      } else if (wasFeatures) {
        void features.open(graph);
      } else if (wasHealth) {
        void health.open(graph);
      } else if (priorTrace && graph.symbols.has(priorTrace.entry)) {
        void investigation.start(graph, {
          entry: priorTrace.entry,
          direction: priorTrace.direction,
        });
      } else if (priorInspected) {
        const file = graph.files.get(priorInspected.file);
        if (file) {
          const symbol =
            priorInspected.symbol && graph.symbols.has(priorInspected.symbol)
              ? priorInspected.symbol
              : undefined;
          panel.inspect(graph, file, symbol);
        }
      }
    }
    message.hidden = !!graph?.files.size || build.active();
    message.textContent = "No indexed modules.";
    status.textContent = isStaticDemo() ? "Demo" : "Live";
    status.className = "live";
    if (graph && graph.index.modules.length > 0) {
      prewarmLightweight(graph);
    }
    if (graph && build.active() && build.activeTab() === "blueprint" && !isStaticDemo()) {
      build.pollBlueprint(graph);
    }
  } catch (error) {
    status.textContent = graph ? "Stale" : "Unavailable";
    status.className = "stale";
    message.hidden = false;
    message.textContent = request.signal.aborted
      ? "Refresh canceled."
      : error instanceof Error
        ? error.message
        : "Index unavailable.";
    message.append(button("Retry", () => update(true), "link"));
  } finally {
    refresh.classList.remove("busy");
    refresh.title = "Reindex project";
    refresh.setAttribute("aria-label", refresh.title);
    active = undefined;
  }
}
refresh.onclick = () => {
  if (active) active.abort();
  else {
    clearRevisionCache();
    void update(true);
  }
};

const hideTestsBtn = document.getElementById("hide-tests");
if (hideTestsBtn) {
  hideTestsBtn.onclick = () => {
    if (!rawIndex) return;
    hideTests = !hideTests;
    const testCount = rawIndex.modules.filter((m) => isTestOrBenchPath(m.path)).length;
    hideTestsBtn.setAttribute("aria-pressed", String(hideTests));
    const labelSpan = hideTestsBtn.querySelector("span");
    if (labelSpan) {
      labelSpan.textContent = hideTests
        ? `Tests hidden (${testCount})`
        : `Showing tests (${testCount})`;
    }
    graph = buildActiveGraph(rawIndex);
    depth = { level: "world" };
    page = 0;
    panel.close();
    tree(graph);
    render(true);
  };
}

function executeDirectorStop(stop: DirectorStop) {
  if (!graph) return;
  const closeOverlays = () => {
    build.close();
    refactor.close();
    guide.close();
    changes.close();
    features.close();
    health.close();
    investigation.close();
    panel.close();
    list = false;
  };

  if (stop.view === "blueprint") {
    closeOverlays();
    build.open(graph, "blueprint");
    return;
  }
  if (stop.view === "diff") {
    closeOverlays();
    void changes.open(graph);
    return;
  }
  if (stop.view === "feature") {
    closeOverlays();
    worldExpanded = false;
    depth = { level: "world" };
    if (stop.moduleId && graph.files.has(stop.moduleId)) {
      void features.open(graph, { moduleId: stop.moduleId, title: stop.title });
    } else {
      void features.open(graph);
    }
    return;
  }
  if (stop.view === "logic" && stop.moduleId && graph.files.has(stop.moduleId)) {
    plainEnglish = stop.plainEnglish ?? true;
    const file = graph.files.get(stop.moduleId);
    const symId = stop.symbolId ?? file?.symbols[0]?.id;
    if (symId) {
      void openFunctionDepth(stop.moduleId, symId);
    } else {
      void openFileDepth(stop.moduleId);
    }
    return;
  }
  if (stop.view === "module" && stop.moduleId && graph.files.has(stop.moduleId)) {
    void openFileDepth(stop.moduleId);
    return;
  }
  if (stop.view === "area" || stop.view === "folder") {
    closeOverlays();
    showFolders = true;
    const gKey =
      stop.groupKey ?? (stop.moduleId ? graph.owners.get(stop.moduleId)?.key : undefined);
    if (gKey && graph.groups.has(gKey)) {
      depth = { level: "group", groupKey: gKey };
      page = 0;
      render(true);
      if (stop.moduleId) canvas.spotlight(new Set([stop.moduleId]));
      return;
    }
  }
  // Default: World Map view with optional spotlight on group/module.
  closeOverlays();
  worldExpanded = false;
  depth = { level: "world" };
  page = 0;
  render(true);
  const spotKey = stop.groupKey ?? stop.moduleId;
  if (spotKey) canvas.spotlight(new Set([spotKey]));
}

let pendingDirectorStory: ProductCapabilityMap | undefined;
let pendingDirectorStop: DirectorStop | undefined;

function normalizedClientRoot(dir?: string): string {
  return (dir ?? "").replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

function needsWorkspaceSync(rootDir?: string, repository?: string): boolean {
  if (rootDir && workspaceState?.active.rootDir) {
    if (normalizedClientRoot(rootDir) !== normalizedClientRoot(workspaceState.active.rootDir)) {
      return true;
    }
  }
  if (repository && graph && graph.index.repository !== repository) {
    return true;
  }
  return false;
}

function triggerDirectorWorkspaceReload() {
  active?.abort();
  active = undefined;
  clearRevisionCache();
  void refreshWorkspaceMeta();
  void update(true);
}

const director = agentDirector({
  executeStop(stop, rootDir) {
    if (needsWorkspaceSync(rootDir)) {
      pendingDirectorStop = stop;
      pendingDirectorStory = undefined;
      triggerDirectorWorkspaceReload();
      return;
    }
    executeDirectorStop(stop);
  },
  openFeatureStory(story, rootDir) {
    if (needsWorkspaceSync(rootDir, story.repository)) {
      pendingDirectorStory = story;
      pendingDirectorStop = undefined;
      if (graph) {
        build.close();
        refactor.close();
        guide.close();
        changes.close();
        health.close();
        investigation.close();
        panel.close();
        list = false;
        worldExpanded = false;
        depth = { level: "world" };
        features.openStory(graph, story);
      }
      triggerDirectorWorkspaceReload();
      return;
    }
    if (!graph) {
      pendingDirectorStory = story;
      return;
    }
    pendingDirectorStory = undefined;
    build.close();
    refactor.close();
    guide.close();
    changes.close();
    health.close();
    investigation.close();
    panel.close();
    list = false;
    worldExpanded = false;
    depth = { level: "world" };
    features.openStory(graph, story);
  },
  syncWorkspace(rootDir) {
    if (!needsWorkspaceSync(rootDir)) return;
    pendingDirectorStory = undefined;
    pendingDirectorStop = undefined;
    depth = { level: "world" };
    worldExpanded = false;
    page = 0;
    triggerDirectorWorkspaceReload();
  },
});

// Collapse Files sidebar automatically on compact Side Pane widths so the full white map has breathing room.
if (isMcpApp() && window.innerWidth < 960) {
  get("sidebar").hidden = true;
}

function syncMapNavPressed() {
  const mapBtn = document.getElementById("mode-map");
  if (!mapBtn) return;
  const anySubMode =
    guide.active() ||
    changes.active() ||
    investigation.active() ||
    health.active() ||
    features.active() ||
    build.active();
  mapBtn.setAttribute("aria-pressed", String(!anySubMode));
}

const modeMapBtn = document.getElementById("mode-map");
if (modeMapBtn) {
  modeMapBtn.onclick = () => {
    if (!graph) return;
    const wasCustom = features.active() || build.active();
    build.close();
    refactor.close();
    guide.close();
    changes.close();
    features.close();
    health.close();
    investigation.close();
    panel.close();
    list = false;
    if (wasCustom || depth.level !== "world" || worldExpanded) {
      worldExpanded = false;
      depth = { level: "world" };
      page = 0;
      render(true);
    }
    syncMapNavPressed();
  };
}

for (const modeId of ["guide", "changes", "trace", "health", "features", "build"]) {
  new MutationObserver(syncMapNavPressed).observe(get(modeId), {
    attributes: true,
    attributeFilter: ["aria-pressed"],
  });
}

void update().then(() => {
  if (!isStaticDemo()) director.connect();
});
if (!isStaticDemo() && !isMcpApp()) {
  setInterval(() => {
    if (!document.hidden && !active) void update();
  }, 10000);
}
