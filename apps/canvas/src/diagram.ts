import type { ArchitectureIntent } from "@codemap/air";
import type { DeepBounds } from "./deep-views.js";
import { button, category, el, fileButton, get, icon, svg } from "./dom.js";
import {
  type Box,
  type Bundle,
  basename,
  computeFolderFrames,
  type FlowDirection,
  type FolderFrame,
  folderOfNode,
  type Graph,
  type Lens,
  layout,
  layoutWithFolders,
  matches,
  maxRows,
  type Node,
  type Point,
  type Projection,
  portraitWidth,
  width,
} from "./graph.js";
import type { GuardrailOverlay } from "./guardrails-view.js";
import type { Review } from "./health-model.js";
import { routes } from "./routes.js";

import { type CallEdge, moduleOf, type TraceSelection, traceMap } from "./trace-map.js";

export type DiveTarget = {
  readonly kind: "group" | "file" | "function" | "call";
  readonly id: string;
};

export interface DiffOverlay {
  readonly addedModules: ReadonlySet<string>;
  readonly modifiedModules: ReadonlySet<string>;
  readonly addedGroups: ReadonlySet<string>;
  readonly modifiedGroups: ReadonlySet<string>;
  readonly addedEdges: ReadonlySet<string>;
  readonly crossFolderAddedEdges: ReadonlySet<string>;
  readonly focusedKey?: string;
}

interface Actions {
  open: (node: Node) => void;
  inspect: (file: string, symbol?: string) => void;
  bundle: (bundle: Bundle) => void;
  diveIn?: (target: DiveTarget) => void;
  zoomOut?: () => void;
  parentLabel?: () => string | undefined;
  simulateMove?: (fileId: string, suggestedFolder: string) => void;
}

export function diagram(actions: Actions) {
  get("viewport").tabIndex = 0;
  const viewport = get("viewport"),
    world = get("world"),
    mini = get("mini"),
    cue = get("zoom-cue");
  const portrait = matchMedia("(max-width: 660px)");
  const pins = new Map<string, Point>();
  const orient = ({ x, y }: Point) => (portrait.matches ? { x: y, y: x } : { x, y });
  const span = () => (portrait.matches ? portraitWidth : width);
  let paths: ReturnType<typeof routes<Bundle | CallEdge>> = [];
  let selection: TraceSelection | undefined;
  let review: Review | undefined;
  let diff: DiffOverlay | undefined;
  let guardrail: GuardrailOverlay | undefined;
  let spotlightKeys: ReadonlySet<string> | undefined;
  let boxes = new Map<string, Box>();
  let folderFrames: FolderFrame[] = [];
  let customBounds: DeepBounds | undefined;
  let graph: Projection = { nodes: [], bundles: [] };
  let fullGraph: Graph | undefined;
  let intent: ArchitectureIntent | undefined;
  let flowDirection: FlowDirection = "provides";
  let showFolders = true;
  let lens: Lens = "all";
  let offset = { x: 0, y: 0 },
    scale = 1;
  let drag: { origin: Point; initial: Point; key?: string; moved: boolean } | undefined;
  let cueTimer: number | undefined;
  let glideTimer: number | undefined;
  let transitionUntil = 0;

  function showCue(text?: string) {
    window.clearTimeout(cueTimer);
    if (!text) {
      cue.hidden = true;
      return;
    }
    cue.textContent = text;
    cue.hidden = false;
    cueTimer = window.setTimeout(() => {
      cue.hidden = true;
    }, 1100);
  }

  const bounds = (): DeepBounds => {
    if (customBounds) return customBounds;
    const list = [...boxes.values()];
    const labels = paths.map((p) => p.label);
    const frameXs = folderFrames.flatMap((f) => [f.x, f.x + f.width]);
    const frameYs = folderFrames.flatMap((f) => [f.y, f.y + f.height]);
    const rawX = Math.min(...list.map((b) => b.x), ...labels.map((p) => p.x - 12));
    const rawY = Math.min(...list.map((b) => b.y), ...labels.map((p) => p.y - 12));
    const rawMaxX = Math.max(...list.map((b) => b.x + span()), ...labels.map((p) => p.x + 12));
    const rawMaxY = Math.max(...list.map((b) => b.y + b.height), ...labels.map((p) => p.y + 12));
    const base = portrait.matches
      ? { x: rawY, y: rawX, maxX: rawMaxY, maxY: rawMaxX }
      : { x: rawX, y: rawY, maxX: rawMaxX, maxY: rawMaxY };
    const x = Math.min(base.x, ...frameXs);
    const y = Math.min(base.y, ...frameYs);
    const w = Math.max(base.maxX, ...frameXs) - x;
    const h = Math.max(base.maxY, ...frameYs) - y;
    return { x, y, w, h };
  };
  function transform() {
    world.style.transform = `translate(${offset.x}px,${offset.y}px) scale(${scale})`;
    viewport.style.backgroundPosition = `${offset.x}px ${offset.y}px`;
    viewport.style.backgroundSize = `${22 * scale}px ${22 * scale}px`;
    viewport.classList.toggle("compact", !customBounds && scale < 0.36);
    viewport.classList.toggle("vertical", !customBounds && portrait.matches);
    get("percent").textContent = `${Math.round(scale * 100)}%`;
    mini.replaceChildren();
    if (!boxes.size && !customBounds) return;
    const { x, y, w, h } = bounds();
    mini.setAttribute("viewBox", `${x - 95} ${y - 85} ${w + 190} ${h + 170}`);
    if (customBounds) {
      for (const item of world.querySelectorAll<HTMLElement>(
        ".world-region, .fn-card, .logic-node, .feature-stage, .build-node",
      )) {
        const ix = Number.parseFloat(item.style.left) || 0;
        const iy = Number.parseFloat(item.style.top) || 0;
        const iw = Number.parseFloat(item.style.width) || 220;
        const ih =
          Number.parseFloat(item.style.height) || Number.parseFloat(item.style.minHeight) || 64;
        mini.append(svg("rect", { x: ix, y: iy, width: iw, height: ih, rx: 10, class: "layers" }));
      }
    } else {
      for (const frame of folderFrames) {
        mini.append(
          svg("rect", {
            x: frame.x,
            y: frame.y,
            width: frame.width,
            height: frame.height,
            rx: 12,
            class: "mini-folder",
          }),
        );
      }
      for (const node of graph.nodes) {
        const box = boxes.get(node.key);
        if (box)
          mini.append(
            svg("rect", {
              ...orient(box),
              width: portrait.matches ? box.height : width,
              height: portrait.matches ? portraitWidth : box.height,
              rx: 10,
              class: category(node.group.name),
            }),
          );
      }
    }
    mini.append(
      svg("rect", {
        x: -offset.x / scale,
        y: -offset.y / scale,
        width: viewport.clientWidth / scale,
        height: viewport.clientHeight / scale,
        class: "window",
      }),
    );
  }
  function fit() {
    if ((!boxes.size && !customBounds) || !viewport.clientWidth) return;
    const { x, y, w, h } = bounds();
    const vw = viewport.clientWidth,
      vh = viewport.clientHeight;
    const detail = !!graph.nodes[0]?.file || !!customBounds;
    const featureMode = get("workspace").classList.contains("feature-mode");
    scale = Math.max(
      0.14,
      Math.min(
        1.1,
        (vw - (portrait.matches ? 24 : 96)) / Math.max(1, w),
        (vh - (featureMode ? 245 : detail ? 210 : 155)) / Math.max(1, h),
      ),
    );
    offset = {
      x: vw / 2 - (x + w / 2) * scale,
      y: vh / 2 + (featureMode ? 48 : detail ? 26 : 0) - (y + h / 2) * scale,
    };
    transform();
  }
  function panToBox(x: number, y: number, w: number, h: number, targetScale?: number) {
    if (!viewport.clientWidth) return;
    const vw = viewport.clientWidth,
      vh = viewport.clientHeight;
    const fitScale = Math.min(1.12, (vw - 140) / Math.max(1, w), (vh - 240) / Math.max(1, h));
    const nextScale = targetScale ?? Math.max(0.55, Math.min(1.05, fitScale));
    window.clearTimeout(glideTimer);
    world.classList.add("gliding");
    scale = nextScale;
    offset = {
      x: vw / 2 - (x + w / 2) * scale,
      y: vh / 2 - (y + h / 2) * scale + 36,
    };
    transform();
    glideTimer = window.setTimeout(() => {
      world.classList.remove("gliding");
    }, 520);
  }
  function zoom(next: number, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
    next = Math.min(2.6, Math.max(0.12, next));
    offset = { x: x - ((x - offset.x) * next) / scale, y: y - ((y - offset.y) * next) / scale };
    scale = next;
    transform();
  }
  let hovered: string | undefined;
  function updateHover(key?: string) {
    if (selection || review || diff || guardrail || spotlightKeys) key = undefined;
    if (hovered === key) return;
    hovered = key;
    const neighbors = new Set<string>();
    if (hovered) {
      neighbors.add(hovered);
      for (const wire of world.querySelectorAll<SVGGElement>(".wire")) {
        const from = wire.dataset["from"] ?? "";
        const to = wire.dataset["to"] ?? "";
        const out = from === hovered;
        const incoming = to === hovered;
        wire.classList.toggle("hover-out", out);
        wire.classList.toggle("hover-in", incoming);
        wire.classList.toggle("hover-dim", !out && !incoming);
        if (out && to) neighbors.add(to);
        if (incoming && from) neighbors.add(from);
      }
      for (const node of world.querySelectorAll<HTMLElement>(".node")) {
        const id = node.dataset["key"] ?? "";
        node.classList.toggle("hover-dim", !neighbors.has(id));
        node.classList.toggle("hover-neighbor", id !== hovered && neighbors.has(id));
      }
    } else {
      for (const wire of world.querySelectorAll<SVGGElement>(".wire")) {
        wire.classList.remove("hover-out", "hover-in", "hover-dim");
      }
      for (const node of world.querySelectorAll<HTMLElement>(".node")) {
        node.classList.remove("hover-dim", "hover-neighbor");
      }
    }
  }
  function drawEdges() {
    const layer = svg("svg", { class: "wires", width: 1, height: 1 });
    const overlay = selection && traceMap(graph, selection);
    const edges: (Bundle | CallEdge)[] = overlay?.edges ?? graph.bundles;
    paths = routes(boxes, edges, span());
    for (const { bundle, d, sx, sy, ex, ey, dir, label } of paths) {
      const calls = "sites" in bundle ? bundle : undefined;
      const links =
        "links" in bundle
          ? bundle.links.filter((link) =>
              review ? review.links.has(link.declaration.id) : matches(link, lens),
            )
          : [];
      const count = calls ? (calls.observed ?? calls.sites.length) : links.length;
      if (!count) continue;
      const runtimeEdge = calls?.observed !== undefined;
      const fromName = basename(bundle.from);
      const toName = basename(bundle.to);
      const fromNode = graph.nodes.find((n) => n.key === bundle.from);
      const toNode = graph.nodes.find((n) => n.key === bundle.to);
      const fromFolder = fromNode ? folderOfNode(fromNode) : undefined;
      const toFolder = toNode ? folderOfNode(toNode) : undefined;
      const crossFolder = !calls && !!fromFolder && !!toFolder && fromFolder !== toFolder;
      const boundarySuffix = crossFolder ? " · crosses folder boundary" : "";
      const edgeLabel = calls
        ? `${fromName} → ${toName} (${count} ${
            runtimeEdge
              ? count === 1
                ? "observed call"
                : "observed calls"
              : count === 1
                ? "call"
                : "calls"
          })`
        : flowDirection === "provides"
          ? `${fromName} supplies ${count} ${count === 1 ? "link" : "links"} → ${toName}${boundarySuffix}`
          : `${fromName} imports ${count} ${count === 1 ? "link" : "links"} from ${toName}${boundarySuffix}`;
      const diffEdgeKey = `${bundle.from}\0${bundle.to}`;
      const diffAddedEdge = !calls && !!diff?.addedEdges.has(diffEdgeKey);
      const diffCrossEdge = !calls && !!diff?.crossFolderAddedEdges.has(diffEdgeKey);
      const diffDimEdge = !calls && !!diff && !diffAddedEdge;
      const guardViolEdge = !calls && !!guardrail?.violatedEdges.has(diffEdgeKey);
      const guardDimEdge = !calls && !!guardrail && !guardViolEdge;
      const spotDimEdge =
        !calls &&
        !diff &&
        !guardrail &&
        !!spotlightKeys?.size &&
        !spotlightKeys.has(bundle.from) &&
        !spotlightKeys.has(bundle.to);
      const g = svg("g", {
        class: calls
          ? "wire call" +
            (runtimeEdge ? " runtime" : "") +
            (calls.failed ? " failed" : "") +
            (calls.active ? " current" : "")
          : review
            ? "wire evidence"
            : guardViolEdge
              ? "wire guardrail-violation"
              : guardDimEdge
                ? "wire guardrail-dim"
                : diffCrossEdge
                  ? "wire diff-edge-cross"
                  : diffAddedEdge
                    ? "wire diff-edge-added"
                    : diffDimEdge
                      ? "wire diff-edge-dim"
                      : spotDimEdge
                        ? "wire spotlight-dim"
                        : crossFolder
                          ? "wire cross-folder"
                          : "wire",
        tabindex: 0,
        role: "button",
        "data-from": bundle.from,
        "data-to": bundle.to,
        "aria-label": edgeLabel,
      });
      g.append(svg("title"));
      const tip = g.lastChild;
      if (tip) tip.textContent = edgeLabel;
      const open = () => {
        if (calls) {
          selection?.choose(calls.sites);
          return;
        }
        actions.bundle({ from: bundle.from, to: bundle.to, links });
        g.classList.add("selected");
      };
      g.onclick = open;
      g.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      };
      const dash =
        !calls && links.every((l) => l.declaration.kind === "re-export") ? "6 4" : "none";
      g.append(
        svg("path", { d, class: "halo" }),
        svg("path", { d, class: "line", "stroke-dasharray": dash }),
        svg("path", { d, class: "hit" }),
        svg("circle", { cx: sx, cy: sy, r: 4 }),
        svg("path", { d: `M${ex} ${ey} l${-9 * dir} -5 v10Z`, class: "arrow" }),
      );
      if (portrait.matches) g.setAttribute("transform", "matrix(0 1 1 0 0 0)");
      const text = svg("text", { x: label.x, y: label.y + 4, "text-anchor": "middle" });
      if (portrait.matches)
        text.setAttribute("transform", `matrix(0 1 1 0 ${label.x - label.y} ${label.y - label.x})`);
      text.textContent = String(count);
      const half = Math.max(11, text.textContent.length * 5 + 4);
      if (count > 1 || !graph.nodes[0]?.file)
        g.append(
          svg("rect", { x: label.x - half, y: label.y - 10, width: half * 2, height: 20, rx: 7 }),
          text,
        );
      layer.append(g);
    }
    for (const item of world.querySelectorAll<HTMLElement>("[data-id],[data-key]")) {
      const id = item.dataset["id"] ?? item.dataset["key"] ?? "";
      const participants = overlay?.participants ?? review?.participants;
      const isAdded = !!diff && (diff.addedModules.has(id) || diff.addedGroups.has(id));
      const isModified =
        !!diff && !isAdded && (diff.modifiedModules.has(id) || diff.modifiedGroups.has(id));
      const isDiffUnchanged = !!diff && !isAdded && !isModified;
      item.classList.toggle("muted", !!participants && !participants.has(id));
      item.classList.toggle("diagnosed", review?.participants.has(id) ?? false);
      item.classList.toggle("runtime-failed", overlay?.failed.has(id) ?? false);
      item.classList.toggle("diff-added", isAdded);
      item.classList.toggle("diff-modified", isModified);
      item.classList.toggle("diff-unchanged", isDiffUnchanged);
      item.classList.toggle("diff-focus", !!diff?.focusedKey && id === diff.focusedKey);
      item.classList.toggle(
        "traced",
        !!selection &&
          (id === overlay?.current ||
            id === selection.active.symbol ||
            id === moduleOf(selection.active.symbol)),
      );
    }
    for (const nodeEl of world.querySelectorAll<HTMLElement>(".node")) {
      const nodeKey = nodeEl.dataset["key"] ?? "";
      let childMatch = false;
      for (const row of nodeEl.querySelectorAll<HTMLElement>(".file[data-id]")) {
        const rid = row.dataset["id"] ?? "";
        const hit = !!spotlightKeys?.size && spotlightKeys.has(rid);
        row.classList.toggle("spotlight-row", hit);
        if (hit) childMatch = true;
      }
      const isSpot = !!spotlightKeys?.size && (spotlightKeys.has(nodeKey) || childMatch);
      const isSpotDim = !!spotlightKeys?.size && !isSpot;
      const isGuardViol = !!guardrail?.violatedNodes.has(nodeKey);
      const isGuardDim = !!guardrail && !isGuardViol;
      nodeEl.classList.toggle("spotlight", isSpot);
      nodeEl.classList.toggle("spotlight-dim", isSpotDim);
      nodeEl.classList.toggle("guardrail-violated", isGuardViol);
      nodeEl.classList.toggle("guardrail-dim", isGuardDim);
    }
    world.querySelector(".wires")?.remove();
    world.prepend(layer);
    if (selection || review || diff || guardrail || spotlightKeys) updateHover(undefined);
    else if (hovered) {
      const key = hovered;
      hovered = undefined;
      updateHover(key);
    }
  }
  function tile(node: Node, box: Box) {
    const { group, file } = node;
    const section = el("div", `node ${category(group.name)}`);
    section.dataset["key"] = node.key;
    section.dataset["enterKind"] = file ? "file" : "group";
    section.dataset["enterId"] = file ? file.id : group.key;
    section.dataset["enterLabel"] = file ? basename(file.path) : group.name;
    section.onpointerenter = () => updateHover(node.key);
    section.onpointerleave = () => {
      if (hovered === node.key) updateHover(undefined);
    };
    section.ondblclick = (e) => {
      e.stopPropagation();
      if (file) actions.diveIn?.({ kind: "file", id: file.id });
      else actions.open(node);
    };
    position(section, box);
    section.style.height = `${portrait.matches ? portraitWidth : box.height}px`;
    section.style.width = `${portrait.matches ? box.height : width}px`;
    const heading = button(
      file ? basename(file.path) : group.name,
      () => actions.open(node),
      "heading",
      file ? "code" : category(group.name),
    );
    heading.title = (file ? "Inspect " : "Explore ") + node.key;
    if (file) heading.dataset["id"] = file.id;
    const items = file
      ? file.symbols
      : [...group.files].sort(
          (a, b) =>
            (intent?.modules[b.id]?.importance ?? 0) - (intent?.modules[a.id]?.importance ?? 0) ||
            a.path.localeCompare(b.path),
        );
    heading.append(
      el("small", "", String(items.length)),
      icon(pins.has(node.key) ? "pin" : "expand"),
    );
    section.append(heading);
    const modIntent = file ? intent?.modules[file.id] : undefined;
    const groupIntent = !file ? intent?.groups[group.key] : undefined;
    const placement = file ? fullGraph?.folders.misplacedByModule[file.id] : undefined;
    if (placement) section.classList.add("misplaced");
    if (modIntent || groupIntent) {
      const meta = el("div", "node-meta");
      const badgeRow = el("div", "node-badge-row");
      const badgeTone = modIntent ? modIntent.role : (groupIntent?.kind ?? "package");
      const badgeText = modIntent ? modIntent.roleLabel : (groupIntent?.roleLabel ?? "Module");
      badgeRow.append(el("span", `role-badge role-${badgeTone}`, badgeText));
      if (placement) {
        const flag = el("button", "misplaced-pill misplaced-action", "Move?");
        flag.type = "button";
        flag.title = `${placement.reason}\nClick to simulate move`;
        flag.onclick = (e) => {
          e.stopPropagation();
          if (file) actions.simulateMove?.(file.id, placement.suggestedFolder);
        };
        badgeRow.append(flag);
      }
      meta.append(badgeRow);
      const summaryText = modIntent ? modIntent.intent : (groupIntent?.summary ?? "");
      if (summaryText) {
        const desc = el("p", "node-intent", summaryText);
        desc.title = summaryText;
        meta.append(desc);
      }
      section.append(meta);
    }
    const rowCap = !file && graph.nodes.length > 10 ? 2 : maxRows;
    const limit = items.length > rowCap ? rowCap - 1 : rowCap;
    for (const item of items.slice(0, limit)) {
      const row =
        "path" in item
          ? fileButton(basename(item.path), () => actions.inspect(item.id))
          : button(item.name, () => actions.inspect(node.key, item.id), "symbol", "code");
      row.dataset["id"] = item.id;
      if ("path" in item) {
        const itemRole = intent?.modules[item.id]?.role;
        if (itemRole === "main-export") {
          row.append(el("span", "row-tag main-export", "MAIN"));
        } else if (itemRole === "entry-point") {
          row.append(el("span", "row-tag entry-point", "ENTRY"));
        } else if (itemRole === "core-hub") {
          row.append(el("span", "row-tag core-hub", "HUB"));
        }
      }
      section.append(row);
    }
    if (items.length > limit)
      section.append(button(`+ ${items.length - limit} more`, () => actions.open(node), "more"));
    if (!items.length) section.append(el("span", "empty", "No indexed symbols"));
    heading.onpointerdown = (e) => {
      if (e.button !== 0) return;
      drag = {
        key: node.key,
        origin: { x: e.clientX, y: e.clientY },
        initial: { x: box.x, y: box.y },
        moved: false,
      };
      heading.setPointerCapture(e.pointerId);
    };
    heading.onkeydown = (e) => {
      if (!e.shiftKey || !e.key.startsWith("Arrow")) return;
      e.preventDefault();
      e.stopPropagation();
      const delta = orient({
        x: e.key === "ArrowLeft" ? -20 : e.key === "ArrowRight" ? 20 : 0,
        y: e.key === "ArrowUp" ? -20 : e.key === "ArrowDown" ? 20 : 0,
      });
      box.x += delta.x;
      box.y += delta.y;
      move(section, node.key, box);
    };
    return section;
  }
  function position(section: HTMLElement, box: Box) {
    const point = orient(box);
    section.style.left = `${point.x}px`;
    section.style.top = `${point.y}px`;
  }
  function drawFolderFrames() {
    for (const existing of world.querySelectorAll(".folder-boundary")) existing.remove();
    if (!showFolders || !fullGraph) {
      folderFrames = [];
      return;
    }
    folderFrames = computeFolderFrames(boxes, graph.nodes, fullGraph, portrait.matches);
    const fragment = document.createDocumentFragment();
    for (const frame of folderFrames) {
      const box = el(
        "section",
        `folder-boundary grade-${frame.cohesionGrade}${frame.misplacedCount > 0 ? " has-misplaced" : ""}`,
      );
      box.style.left = `${frame.x}px`;
      box.style.top = `${frame.y}px`;
      box.style.width = `${frame.width}px`;
      box.style.height = `${frame.height}px`;
      box.setAttribute("aria-label", `Folder boundary ${frame.label}`);
      const head = el("div", "folder-boundary-head");
      head.append(
        icon("folder"),
        el("span", "folder-boundary-path", frame.label),
        el("span", "folder-boundary-count", `${frame.fileCount} files`),
        el("span", `cohesion-pill grade-${frame.cohesionGrade}`, frame.cohesionLabel),
      );
      if (frame.misplacedCount > 0) {
        const firstMisplaced = fullGraph.folders.folders[frame.path]?.misplaced[0];
        const badge = el(
          "button",
          "misplaced-pill misplaced-action",
          `${frame.misplacedCount} ${frame.misplacedCount === 1 ? "move?" : "moves?"}`,
        );
        badge.type = "button";
        badge.title = `${frame.misplacedCount} file(s) inside ${frame.path} have stronger ties to another folder. Click to simulate.`;
        badge.onclick = (e) => {
          e.stopPropagation();
          if (firstMisplaced) {
            actions.simulateMove?.(firstMisplaced.moduleId, firstMisplaced.suggestedFolder);
          }
        };
        head.append(badge);
      }
      box.append(head);
      fragment.append(box);
    }
    world.prepend(fragment);
  }
  function move(section: HTMLElement, key: string, box: Box) {
    if (!pins.has(key)) section.querySelector(".heading svg:last-child")?.replaceWith(icon("pin"));
    pins.set(key, { x: box.x, y: box.y });
    position(section, box);
    get("reset").hidden = false;
    drawFolderFrames();
    drawEdges();
    transform();
  }
  function show(
    next: Projection,
    refit: boolean,
    meta?: {
      graph?: Graph;
      intent?: ArchitectureIntent;
      flow?: FlowDirection;
      showFolders?: boolean;
    },
  ) {
    customBounds = undefined;
    showCue();
    graph = next;
    if (meta?.graph) fullGraph = meta.graph;
    if (meta?.intent) intent = meta.intent;
    if (meta?.flow) flowDirection = meta.flow;
    if (meta?.showFolders !== undefined) showFolders = meta.showFolders;
    if (showFolders && fullGraph) {
      const laid = layoutWithFolders(graph, fullGraph, portrait.matches);
      boxes = laid.boxes;
      folderFrames = laid.frames;
    } else {
      boxes = layout(graph, portrait.matches);
      folderFrames = [];
    }
    world.replaceChildren();
    for (const node of graph.nodes) {
      const box = boxes.get(node.key);
      if (!box) continue;
      Object.assign(box, pins.get(node.key));
      world.append(tile(node, box));
    }
    drawFolderFrames();
    drawEdges();
    if (refit && boxes.size) fit();
    else transform();
  }
  function showCustom(
    renderCustom: (world: HTMLElement) => DeepBounds,
    refit = true,
    focusTop = false,
  ) {
    showCue();
    boxes = new Map();
    folderFrames = [];
    paths = [];
    graph = { nodes: [], bundles: [] };
    customBounds = renderCustom(world);
    if (refit && focusTop && viewport.clientWidth) {
      const { x, y, w, h } = customBounds;
      const vw = viewport.clientWidth,
        vh = viewport.clientHeight;
      const fitScale = Math.min(1, (vw - 96) / Math.max(1, w), (vh - 210) / Math.max(1, h));
      if (fitScale < 0.72) {
        scale = Math.min(0.92, (vw - 96) / Math.max(1, w));
        offset = { x: vw / 2 - (x + w / 2) * scale, y: 122 - y * scale };
        transform();
        return;
      }
      fit();
    } else if (refit) {
      fit();
    } else {
      transform();
    }
  }
  viewport.onwheel = (e) => {
    e.preventDefault();
    const r = viewport.getBoundingClientRect();
    const nextScale = scale * Math.exp(-e.deltaY * 0.0015);
    zoom(nextScale, e.clientX - r.left, e.clientY - r.top);
    if (selection || review) return;
    const now = Date.now();
    if (e.deltaY < 0) {
      const hit =
        e.target instanceof Element ? e.target.closest<HTMLElement>("[data-enter-kind]") : null;
      const kind = hit?.dataset["enterKind"];
      const id = hit?.dataset["enterId"];
      const label = hit?.dataset["enterLabel"];
      if (
        hit &&
        id &&
        (kind === "group" || kind === "file" || kind === "function" || kind === "call")
      ) {
        if (scale >= 1.85 && now > transitionUntil) {
          transitionUntil = now + 650;
          showCue();
          actions.diveIn?.({ kind, id });
          return;
        }
        if (scale >= 1.45) {
          showCue(`Keep zooming in → ${label ?? id}`);
          return;
        }
      }
      showCue();
    } else if (e.deltaY > 0) {
      const parent = actions.parentLabel?.();
      if (parent) {
        if (scale <= 0.34 && now > transitionUntil) {
          transitionUntil = now + 650;
          showCue();
          actions.zoomOut?.();
          return;
        }
        if (scale <= 0.46) {
          showCue(`Keep zooming out ↑ ${parent}`);
          return;
        }
      }
      showCue();
    }
  };
  viewport.onpointerdown = (e) => {
    const panSurface =
      e.target === viewport ||
      e.target === world ||
      (e.target instanceof Element &&
        (e.target.classList.contains("world-region") ||
          e.target.classList.contains("world-parent-frame") ||
          e.target.classList.contains("folder-boundary") ||
          e.target.classList.contains("evo-lane")));
    if (e.button !== 0 || !panSurface) return;
    viewport.setPointerCapture(e.pointerId);
    drag = { origin: { x: e.clientX, y: e.clientY }, initial: offset, moved: false };
  };
  viewport.onpointermove = (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.origin.x,
      dy = e.clientY - drag.origin.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    if (drag.key) {
      const box = boxes.get(drag.key);
      const section = e.target instanceof Element ? e.target.closest(".node") : null;
      if (!box || !(section instanceof HTMLElement)) return;
      const delta = orient({ x: dx, y: dy });
      box.x = drag.initial.x + delta.x / scale;
      box.y = drag.initial.y + delta.y / scale;
      move(section, drag.key, box);
    } else {
      offset = { x: drag.initial.x + dx, y: drag.initial.y + dy };
      transform();
    }
  };
  viewport.onpointerup = () => {
    if (drag?.moved && drag.key)
      viewport.addEventListener("click", (e) => e.stopPropagation(), { once: true, capture: true });
    drag = undefined;
  };
  viewport.onpointercancel = () => {
    drag = undefined;
  };
  viewport.onkeydown = (e) => {
    if (!e.key.startsWith("Arrow")) return;
    e.preventDefault();
    offset.x += e.key === "ArrowLeft" ? 60 : e.key === "ArrowRight" ? -60 : 0;
    offset.y += e.key === "ArrowUp" ? 60 : e.key === "ArrowDown" ? -60 : 0;
    transform();
  };
  mini.onclick = (e) => {
    if (!(mini instanceof SVGSVGElement)) return;
    const matrix = mini.getScreenCTM();
    if (!matrix) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
    offset = {
      x: viewport.clientWidth / 2 - p.x * scale,
      y: viewport.clientHeight / 2 - p.y * scale,
    };
    transform();
  };
  get("in").onclick = () => zoom(scale * 1.2);
  get("out").onclick = () => zoom(scale / 1.2);
  get("percent").onclick = () => zoom(1);
  get("fit").onclick = fit;
  get("reset").onclick = () => {
    pins.clear();
    get("reset").hidden = true;
    show(graph, true);
  };
  portrait.onchange = () => {
    pins.clear();
    get("reset").hidden = true;
    show(graph, true);
  };
  let lastSize = { width: 0, height: 0 };
  new ResizeObserver(() => {
    const vw = viewport.clientWidth,
      vh = viewport.clientHeight;
    if (!vw || !vh) return;
    if (
      !lastSize.width ||
      !lastSize.height ||
      Math.abs(vw - lastSize.width) > 160 ||
      Math.abs(vh - lastSize.height) > 160
    ) {
      lastSize = { width: vw, height: vh };
      if (boxes.size || customBounds) fit();
      return;
    }
    offset = {
      x: offset.x + (vw - lastSize.width) / 2,
      y: offset.y + (vh - lastSize.height) / 2,
    };
    lastSize = { width: vw, height: vh };
    transform();
  }).observe(viewport);
  return {
    show,
    showCustom,
    fit,
    panToBox,
    review(next: Review | undefined) {
      review = next;
      if (!customBounds) drawEdges();
    },
    diffOverlay(next: DiffOverlay | undefined) {
      diff = next;
      if (!customBounds) drawEdges();
    },
    guardrailOverlay(next: GuardrailOverlay | undefined) {
      guardrail = next;
      if (!customBounds) drawEdges();
    },
    spotlight(next: ReadonlySet<string> | undefined) {
      spotlightKeys = next?.size ? next : undefined;
      if (!customBounds) drawEdges();
    },
    highlight(next: TraceSelection | undefined) {
      selection = next;
      if (!customBounds) drawEdges();
    },
    filter(next: Lens) {
      lens = next;
      if (!customBounds) drawEdges();
    },
  };
}
