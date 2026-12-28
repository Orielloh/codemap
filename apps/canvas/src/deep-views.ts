import {
  explainLogicNode,
  type IndexedModule,
  type LogicNode,
  type SourceRange,
} from "@codemap/air";
import type { FileFunctionSummary, FileLogicData } from "./data.js";
import { button, category, el, fileExtBadge, icon, svg } from "./dom.js";
import { basename, type FlowDirection, type Graph } from "./graph.js";
import { layoutLogicDiagram, layoutWorldRegions } from "./logic-layout.js";

export interface DeepBounds {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface WorldActions {
  enterGroup: (groupKey: string) => void;
  enterFile: (fileId: string) => void;
  inspectFile: (fileId: string) => void;
  simulateMove?: (fileId: string, suggestedFolder: string) => void;
}

export function renderWorldMap(
  world: HTMLElement,
  graph: Graph,
  actions: WorldActions,
  flow: FlowDirection = "provides",
): DeepBounds {
  const laid = layoutWorldRegions(graph);
  const layer = svg("svg", { class: "wires world-wires", width: 1, height: 1 });
  const fileLinks: { from: string; to: string; line: SVGElement }[] = [];

  // Draw clean inter-file curves respecting the active flow direction.
  const drawnPairs = new Set<string>();
  for (const link of graph.links) {
    if (!link.to || link.from.id === link.to.id) continue;
    const fromId = flow === "provides" ? link.to.id : link.from.id;
    const toId = flow === "provides" ? link.from.id : link.to.id;
    const pair = `${fromId}\0${toId}`;
    if (drawnPairs.has(pair)) continue;
    drawnPairs.add(pair);
    const a = laid.fileBoxes.get(fromId);
    const b = laid.fileBoxes.get(toId);
    if (!a || !b) continue;
    const ax = a.x + a.width / 2;
    const ay = a.y + a.height / 2;
    const bx = b.x + b.width / 2;
    const by = b.y + b.height / 2;
    const dx = bx - ax;
    const dy = by - ay;
    const cx = (ax + bx) / 2 - dy * 0.14;
    const cy = (ay + by) / 2 + dx * 0.14;
    const g = svg("g", { class: "world-edge", "data-from": fromId, "data-to": toId });
    g.append(svg("path", { d: `M${ax} ${ay} Q${cx} ${cy} ${bx} ${by}`, class: "wline" }));
    layer.append(g);
    fileLinks.push({ from: fromId, to: toId, line: g });
  }

  world.replaceChildren(layer);

  for (const pf of laid.parentFrames) {
    const outer = el("section", "world-parent-frame");
    outer.style.left = `${pf.x}px`;
    outer.style.top = `${pf.y}px`;
    outer.style.width = `${pf.width}px`;
    outer.style.height = `${pf.height}px`;
    const label = el("div", "world-parent-head");
    label.append(icon("folder"), el("span", "", pf.label));
    outer.append(label);
    world.append(outer);
  }

  let hoveredFile: string | undefined;
  function setHover(fileId?: string) {
    if (hoveredFile === fileId) return;
    hoveredFile = fileId;
    const neighbors = new Set<string>();
    if (hoveredFile) neighbors.add(hoveredFile);
    for (const item of fileLinks) {
      const out = !!hoveredFile && item.from === hoveredFile;
      const incoming = !!hoveredFile && item.to === hoveredFile;
      item.line.classList.toggle("active-out", out);
      item.line.classList.toggle("active-in", incoming);
      item.line.classList.toggle("dim", !!hoveredFile && !out && !incoming);
      if (out) neighbors.add(item.to);
      if (incoming) neighbors.add(item.from);
    }
    for (const card of world.querySelectorAll<HTMLElement>(".world-file")) {
      const id = card.dataset["id"] ?? "";
      card.classList.toggle("neighbor", !!hoveredFile && id !== hoveredFile && neighbors.has(id));
      card.classList.toggle("dim", !!hoveredFile && !neighbors.has(id));
    }
  }

  for (const region of laid.regions) {
    const tone = category(region.groupName);
    const box = el("section", `world-region ${tone}`);
    box.style.left = `${region.x}px`;
    box.style.top = `${region.y}px`;
    box.style.width = `${region.width}px`;
    box.style.height = `${region.height}px`;
    box.dataset["enterKind"] = "group";
    box.dataset["enterId"] = region.groupKey;
    box.dataset["enterLabel"] = region.label;

    const groupIntent = graph.intent.groups[region.groupKey];
    const header = button(
      region.label,
      () => actions.enterGroup(region.groupKey),
      "world-region-head",
      "folder",
    );
    if (groupIntent) header.title = groupIntent.summary;
    if (region.boundary) {
      header.append(
        el(
          "span",
          `cohesion-pill grade-${region.boundary.cohesionGrade}`,
          region.boundary.cohesionLabel,
        ),
      );
      if (region.boundary.misplaced.length > 0) {
        const badge = el("span", "misplaced-pill", `${region.boundary.misplaced.length} move?`);
        badge.title = region.boundary.misplaced.map((m) => m.reason).join("\n");
        header.append(badge);
      }
    }
    header.append(el("small", "", `${region.files.length}`), el("span", "dive-hint", "Enter ↘"));
    box.append(header);
    world.append(box);

    for (const file of region.files) {
      const mod = graph.files.get(file.id);
      const modIntent = graph.intent.modules[file.id];
      const placement = graph.folders.misplacedByModule[file.id];
      const roleClass = placement
        ? " misplaced"
        : modIntent &&
            (modIntent.role === "main-export" ||
              modIntent.role === "entry-point" ||
              modIntent.role === "core-hub")
          ? ` role-${modIntent.role}`
          : "";
      const tile = el("div", `world-file ${tone}${roleClass}`);
      tile.style.left = `${file.x}px`;
      tile.style.top = `${file.y}px`;
      tile.style.width = `${file.width}px`;
      tile.style.height = `${file.height}px`;
      tile.dataset["id"] = file.id;
      tile.dataset["enterKind"] = "file";
      tile.dataset["enterId"] = file.id;
      tile.dataset["enterLabel"] = basename(file.path);
      tile.title = placement
        ? `${file.path}\n⚠ ${placement.reason}`
        : modIntent
          ? `${file.path}\n${modIntent.roleLabel}: ${modIntent.intent}`
          : `${file.path} · Double-click or zoom in to inspect logic`;

      const main = el("button", "world-file-btn");
      main.type = "button";
      const badge = fileExtBadge(file.path);
      main.append(el("span", badge.cls, badge.label), el("span", "label", basename(file.path)));
      let moveBtn: HTMLButtonElement | undefined;
      if (placement) {
        moveBtn = el("button", "misplaced-pill misplaced-action", "MOVE?");
        moveBtn.type = "button";
        moveBtn.title = `${placement.reason}\nClick to simulate move`;
        moveBtn.onclick = (e) => {
          e.stopPropagation();
          actions.simulateMove?.(file.id, placement.suggestedFolder);
        };
      } else if (modIntent?.role === "main-export") {
        main.append(el("span", "row-tag main-export", "MAIN"));
      } else if (modIntent?.role === "entry-point") {
        main.append(el("span", "row-tag entry-point", "ENTRY"));
      } else if (modIntent?.role === "core-hub") {
        main.append(el("span", "row-tag core-hub", "HUB"));
      } else {
        main.append(el("small", "", String(mod?.symbols.length ?? 0)));
      }
      main.onclick = () => actions.inspectFile(file.id);
      main.ondblclick = (e) => {
        e.stopPropagation();
        actions.enterFile(file.id);
      };
      const dive = button("", () => actions.enterFile(file.id), "world-dive", "expand");
      dive.title = `Zoom inside ${basename(file.path)}`;
      dive.setAttribute("aria-label", dive.title);
      tile.append(main, ...(moveBtn ? [moveBtn] : []), dive);
      tile.onpointerenter = () => setHover(file.id);
      tile.onpointerleave = () => {
        if (hoveredFile === file.id) setHover(undefined);
      };
      world.append(tile);
    }
  }

  return laid.bounds;
}

export interface FileInternalActions {
  enterFunction: (symbolId: string) => void;
  jumpToSymbol: (moduleId: string, symbolId: string) => void;
  viewCode: (file: IndexedModule, range?: SourceRange) => void;
}

function plainFunctionSummary(fn: FileFunctionSummary): string {
  const parts: string[] = [];
  if (fn.summary.branches) {
    parts.push(
      `checks ${fn.summary.branches} ${fn.summary.branches === 1 ? "decision" : "decisions"}`,
    );
  }
  if (fn.summary.calls) {
    parts.push(`runs ${fn.summary.calls} ${fn.summary.calls === 1 ? "helper" : "helpers"}`);
  }
  if (fn.summary.throws) {
    parts.push("can stop with an error");
  }
  if (fn.summary.returns) {
    parts.push("returns a result");
  }
  if (!parts.length) return "Runs straight through with no branching steps.";
  const joined =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `${(joined ?? "").charAt(0).toUpperCase()}${(joined ?? "").slice(1)}.`;
}

export function renderFileInternals(
  world: HTMLElement,
  file: IndexedModule,
  data: FileLogicData,
  actions: FileInternalActions,
  plainEnglish = false,
): DeepBounds {
  const fns = data.functions;
  if (!fns.length) {
    const empty = el("div", "logic-empty-card");
    empty.style.left = "0px";
    empty.style.top = "0px";
    empty.append(
      el("h2", "", basename(file.path)),
      el(
        "p",
        "",
        "This file defines types, constants, or re-exports with no function bodies to diagram.",
      ),
      button("View code", () => actions.viewCode(file), "primary-inline", "code"),
    );
    world.replaceChildren(empty);
    return { x: 0, y: 0, w: 380, h: 190 };
  }

  // Topological rank by internal calls (callers on left, callees on right).
  const ranks = new Map<string, number>();
  for (let rank = 0; rank < 5; rank++) {
    const ready = fns.filter(
      (fn) =>
        !ranks.has(fn.id) && data.internalEdges.every((e) => e.from !== fn.id || ranks.has(e.to)),
    );
    if (!ready.length) break;
    for (const fn of ready) ranks.set(fn.id, rank);
  }
  const maxRank = Math.max(0, ...ranks.values());
  const columns: FileFunctionSummary[][] = [];
  for (const fn of fns) {
    const col = maxRank - (ranks.get(fn.id) ?? maxRank);
    columns[col] ??= [];
    columns[col].push(fn);
  }

  const cardW = 286;
  const colGap = 110;
  const rowGap = 28;
  const boxes = new Map<string, { x: number; y: number; w: number; h: number }>();
  let colIndex = 0;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;

  for (const group of columns) {
    if (!group?.length) continue;
    for (let start = 0; start < group.length; start += 4) {
      const slice = group.slice(start, start + 4);
      const heights = slice.map(
        (fn) =>
          (plainEnglish ? 152 : 118) +
          Math.min(3, fn.calls.length + (fn.externalCalls.length ? 1 : 0)) * 28,
      );
      const totalH = heights.reduce((a, b) => a + b, 0) + rowGap * (slice.length - 1);
      let y = -totalH / 2;
      const x = colIndex * (cardW + colGap);
      slice.forEach((fn, i) => {
        const h = heights[i] ?? 132;
        boxes.set(fn.id, { x, y, w: cardW, h });
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x + cardW);
        maxY = Math.max(maxY, y + h);
        y += h + rowGap;
      });
      colIndex++;
    }
  }

  const layer = svg("svg", { class: "wires logic-wires", width: 1, height: 1 });
  for (const edge of data.internalEdges) {
    const from = boxes.get(edge.from);
    const to = boxes.get(edge.to);
    if (!from || !to) continue;
    const goingRight = to.x >= from.x;
    const sx = goingRight ? from.x + from.w : from.x;
    const sy = from.y + from.h / 2;
    const ex = goingRight ? to.x : to.x + to.w;
    const ey = to.y + to.h / 2;
    const dir = goingRight ? 1 : -1;
    const bend = Math.max(46, Math.abs(ex - sx) * 0.45);
    const d = `M${sx} ${sy} C${sx + dir * bend} ${sy}, ${ex - dir * bend} ${ey}, ${ex - dir * 9} ${ey}`;
    const g = svg("g", { class: "wire call fn-edge", "data-from": edge.from, "data-to": edge.to });
    g.append(
      svg("path", { d, class: "halo" }),
      svg("path", { d, class: "line" }),
      svg("circle", { cx: sx, cy: sy, r: 4 }),
      svg("path", { d: `M${ex} ${ey} l${-9 * dir} -5 v10Z`, class: "arrow" }),
    );
    layer.append(g);
  }

  world.replaceChildren(layer);

  for (const fn of fns) {
    const box = boxes.get(fn.id);
    if (!box) continue;
    const card = el("div", "fn-card");
    card.style.left = `${box.x}px`;
    card.style.top = `${box.y}px`;
    card.style.width = `${box.w}px`;
    card.style.minHeight = `${box.h}px`;
    card.dataset["id"] = fn.id;
    card.dataset["enterKind"] = "function";
    card.dataset["enterId"] = fn.id;
    card.dataset["enterLabel"] = `${fn.name}()`;

    const head = button(fn.name, () => actions.enterFunction(fn.id), "fn-head", "trace");
    head.append(el("span", "dive-hint", "Logic ↘"));
    head.title = `Zoom into ${fn.name}() logic diagram`;

    const sig = el(
      "div",
      "fn-sig",
      plainEnglish
        ? fn.params.length
          ? `Inputs: ${fn.params.join(", ")}`
          : "No inputs"
        : fn.params.length
          ? `(${fn.params.join(", ")})`
          : "()",
    );
    const plainSummary = plainEnglish ? el("p", "fn-plain", plainFunctionSummary(fn)) : undefined;
    const metrics = el("div", "fn-metrics");
    const pills: string[] = [
      `${fn.summary.branches} ${fn.summary.branches === 1 ? "branch" : "branches"}`,
      `${fn.summary.calls} ${fn.summary.calls === 1 ? "call" : "calls"}`,
      `${fn.summary.returns} ${fn.summary.returns === 1 ? "return" : "returns"}`,
    ];
    if (fn.summary.throws) pills.push(`${fn.summary.throws} throw`);
    for (const text of pills) metrics.append(el("span", "fn-pill", text));

    const body = el("div", "fn-body");
    const crossCalls = fn.calls.filter((c) => c.moduleId !== file.id).slice(0, 2);
    for (const c of crossCalls) {
      const link = button(
        `${c.name}() · ${basename(c.modulePath)}`,
        () => actions.jumpToSymbol(c.moduleId, c.target),
        "fn-link",
        "arrow",
      );
      link.title = `Jump to ${c.name} in ${c.modulePath}`;
      body.append(link);
    }
    if (fn.externalCalls.length) {
      body.append(el("div", "fn-external", `Uses: ${fn.externalCalls.slice(0, 3).join(", ")}`));
    }

    const footer = el("div", "fn-actions");
    footer.append(
      button("Open logic diagram", () => actions.enterFunction(fn.id), "fn-open", "trace"),
      button("Code", () => actions.viewCode(file, fn.range), "fn-code", "code"),
    );

    card.append(head, sig, ...(plainSummary ? [plainSummary] : []), metrics, body, footer);
    card.ondblclick = (e) => {
      e.stopPropagation();
      actions.enterFunction(fn.id);
    };
    world.append(card);
  }

  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export interface LogicActions {
  selectNode: (node: LogicNode) => void;
  diveCall: (targetSymbolId: string) => void;
}

const logicKindBadge: Record<LogicNode["kind"], string> = {
  start: "START",
  decision: "DECISION",
  call: "SUBROUTINE",
  external: "SYSTEM CALL",
  action: "PROCESS",
  callback: "CALLBACK",
  return: "RETURN",
  throw: "THROW",
};

const plainKindBadge: Record<LogicNode["kind"], string> = {
  start: "START",
  decision: "CHECK",
  call: "RUN HELPER",
  external: "EXTERNAL",
  action: "STEP",
  callback: "INLINE LOGIC",
  return: "OUTPUT",
  throw: "ERROR STOP",
};

const plainEdgeLabels: Record<string, string> = {
  Yes: "If true",
  No: "Otherwise",
  Catch: "On error",
  Loop: "Repeat",
  Done: "Finished",
};

export function renderFunctionLogic(
  world: HTMLElement,
  fn: FileFunctionSummary,
  actions: LogicActions,
  plainEnglish = false,
): DeepBounds {
  const laid = layoutLogicDiagram(fn.diagram);
  const layer = svg("svg", { class: "wires logic-wires", width: 1, height: 1 });

  for (const item of laid.edges) {
    const g = svg("g", {
      class: `logic-edge ${item.edge.kind}`,
      "data-from": item.edge.from,
      "data-to": item.edge.to,
    });
    g.append(svg("path", { d: item.d, class: "halo" }), svg("path", { d: item.d, class: "lline" }));
    const { arrowX: ax, arrowY: ay, arrowDir } = item;
    const tip =
      arrowDir === "down"
        ? `M${ax} ${ay} l-5 -9 h10Z`
        : arrowDir === "right"
          ? `M${ax} ${ay} l-9 -5 v10Z`
          : `M${ax} ${ay} l9 -5 v10Z`;
    g.append(svg("path", { d: tip, class: "arrow" }));
    if (item.edge.label) {
      const displayLabel = plainEnglish
        ? (plainEdgeLabels[item.edge.label] ?? item.edge.label)
        : item.edge.label;
      const pillW = Math.max(36, displayLabel.length * 7 + 14);
      const tone =
        item.edge.label === "Yes"
          ? "yes"
          : item.edge.label === "No" || item.edge.label === "Done"
            ? "no"
            : item.edge.label === "Catch"
              ? "catch"
              : "loop";
      g.append(
        svg("rect", {
          x: item.labelX - pillW / 2,
          y: item.labelY - 10,
          width: pillW,
          height: 20,
          rx: 10,
          class: `edge-pill ${tone}`,
        }),
      );
      const text = svg("text", {
        x: item.labelX,
        y: item.labelY + 4,
        "text-anchor": "middle",
        class: `edge-label ${tone}`,
      });
      text.textContent = displayLabel;
      g.append(text);
    }
    layer.append(g);
  }

  world.replaceChildren(layer);

  let selectedId: string | undefined;
  function highlightNode(id?: string) {
    for (const edge of world.querySelectorAll<SVGGElement>(".logic-edge")) {
      const linked = !!id && (edge.dataset["from"] === id || edge.dataset["to"] === id);
      edge.classList.toggle("active", linked);
      edge.classList.toggle("dim", !!id && !linked);
    }
  }

  for (const placed of laid.nodes) {
    const { node } = placed;
    const explanation = plainEnglish ? explainLogicNode(node, fn.params) : undefined;
    const badgeText = plainEnglish ? plainKindBadge[node.kind] : logicKindBadge[node.kind];
    const card = el("div", `logic-node kind-${node.kind}${plainEnglish ? " plain-mode" : ""}`);
    card.style.left = `${placed.x}px`;
    card.style.top = `${placed.y}px`;
    card.style.width = `${placed.width}px`;
    card.style.height = `${placed.height}px`;
    card.dataset["logicId"] = node.id;
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", `${badgeText}: ${explanation?.headline ?? node.label}`);

    if (node.target) {
      card.dataset["enterKind"] = "call";
      card.dataset["enterId"] = node.target;
      card.dataset["enterLabel"] = node.label;
    }

    const top = el("div", "logic-node-top");
    top.append(el("span", "logic-badge", badgeText));
    if (node.target) {
      const dive = button("Dive in ↘", () => actions.diveCall(node.target ?? ""), "logic-dive");
      dive.onclick = (e) => {
        e.stopPropagation();
        if (node.target) actions.diveCall(node.target);
      };
      top.append(dive);
    }

    const expr = el("div", "logic-expr", explanation?.headline ?? node.label);
    expr.title = explanation ? `${explanation.headline}\nCode: ${node.label}` : node.label;
    card.append(top, expr);
    if (plainEnglish && explanation) {
      const subText = node.kind === "start" ? explanation.detail : (node.detail ?? node.label);
      const sub = el("div", `logic-detail${node.kind === "start" ? "" : " code-sub"}`, subText);
      sub.title = node.label;
      card.append(sub);
    } else if (node.detail) {
      card.append(el("div", "logic-detail", node.detail));
    }

    const select = () => {
      for (const elNode of world.querySelectorAll<HTMLElement>(".logic-node.selected")) {
        elNode.classList.remove("selected");
      }
      selectedId = node.id;
      card.classList.add("selected");
      highlightNode(node.id);
      actions.selectNode(node);
    };
    card.onclick = select;
    card.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        select();
      }
    };
    card.ondblclick = (e) => {
      e.stopPropagation();
      if (node.target) actions.diveCall(node.target);
    };
    card.onpointerenter = () => highlightNode(node.id);
    card.onpointerleave = () => highlightNode(selectedId);
    world.append(card);
  }

  return laid.bounds;
}
