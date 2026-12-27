import type { FeatureMap, FeatureStage } from "@codemap/air";
import { type FeatureCatalog, featureMapQuery, featuresCatalog } from "./data.js";
import type { DeepBounds } from "./deep-views.js";
import { button, category, el, get, icon, svg } from "./dom.js";
import { basename, type Graph } from "./graph.js";

export interface FeaturePanelActions {
  renderCustom: (fn: (world: HTMLElement) => DeepBounds, refit?: boolean) => void;
  panToBox: (x: number, y: number, w: number, h: number, scale?: number) => void;
  fit: () => void;
  openLogic: (fileId: string, symbolId: string) => void;
  inspectCode: (fileId: string, symbolId: string) => void;
  onExit: () => void;
}

interface PlacedStage {
  readonly stage: FeatureStage;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

const stageRoleLabel: Record<FeatureStage["role"], string> = {
  entry: "START",
  orchestrator: "ORCHESTRATOR",
  collaborator: "STEP",
  leaf: "RESULT",
};

function layoutFeatureMap(map: FeatureMap): {
  readonly stages: readonly PlacedStage[];
  readonly byId: ReadonlyMap<string, PlacedStage>;
  readonly bounds: DeepBounds;
} {
  if (!map.stages.length) {
    return {
      stages: [],
      byId: new Map(),
      bounds: { x: 0, y: 0, w: 420, h: 220 },
    };
  }

  // BFS depth from entry so execution flows cleanly left -> right.
  const outgoing = new Map<string, string[]>();
  for (const edge of map.edges) {
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge.to);
    outgoing.set(edge.from, list);
  }
  const colOf = new Map<string, number>();
  const startId = map.stages[0]?.symbolId ?? map.entry;
  colOf.set(startId, 0);
  const queue: string[] = [startId];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (!id) continue;
    const col = colOf.get(id) ?? 0;
    for (const next of outgoing.get(id) ?? []) {
      if (!colOf.has(next)) {
        colOf.set(next, col + 1);
        queue.push(next);
      }
    }
  }
  let maxCol = Math.max(0, ...colOf.values());
  for (const stage of map.stages) {
    if (!colOf.has(stage.symbolId)) {
      maxCol++;
      colOf.set(stage.symbolId, maxCol);
    }
  }

  const columns: FeatureStage[][] = [];
  for (const stage of map.stages) {
    const col = colOf.get(stage.symbolId) ?? 0;
    columns[col] ??= [];
    columns[col].push(stage);
  }

  const cardW = 296;
  const cardH = 166;
  const colGap = 116;
  const rowGap = 32;
  const stages: PlacedStage[] = [];
  const byId = new Map<string, PlacedStage>();
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;

  let colIndex = 0;
  for (const group of columns) {
    if (!group?.length) continue;
    // Wrap tall columns into chunks of 4 so the eagle-eye silhouette stays panoramic.
    for (let start = 0; start < group.length; start += 4) {
      const slice = group.slice(start, start + 4);
      const totalH = slice.length * cardH + (slice.length - 1) * rowGap;
      let y = -totalH / 2 + 46;
      const x = colIndex * (cardW + colGap);
      for (const stage of slice) {
        const placed: PlacedStage = { stage, x, y, w: cardW, h: cardH };
        stages.push(placed);
        byId.set(stage.symbolId, placed);
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x + cardW);
        maxY = Math.max(maxY, y + cardH);
        y += cardH + rowGap;
      }
      colIndex++;
    }
  }

  // Reserve room for the eagle-eye banner above the stages.
  const bannerTop = (Number.isFinite(minY) ? minY : 0) - 96;
  return {
    stages,
    byId,
    bounds: {
      x: Number.isFinite(minX) ? minX : 0,
      y: bannerTop,
      w: Number.isFinite(maxX - minX) ? Math.max(540, maxX - minX) : 540,
      h: Number.isFinite(maxY - bannerTop) ? Math.max(300, maxY - bannerTop + 36) : 300,
    },
  };
}

export function featurePanel(actions: FeaturePanelActions) {
  const panel = get("feature-panel");
  const toggle = get("features");
  const input = get("feature-query");
  const runBtn = get("feature-go");
  const listEl = get("feature-list");
  const statusEl = get("feature-status");
  const tourBar = get("feature-tour");
  const workspace = get("workspace");

  let openState = false;
  let currentModel: Graph | undefined;
  let catalog: FeatureCatalog | undefined;
  let activeMap: FeatureMap | undefined;
  let placedStages: readonly PlacedStage[] = [];
  let activeStageIdx = 0;
  let tourTimer: number | undefined;
  let playing = false;
  let req: AbortController | undefined;

  function stopTour() {
    window.clearInterval(tourTimer);
    tourTimer = undefined;
    playing = false;
    updateTourBar();
  }

  function highlightStage(idx: number, glide: boolean) {
    if (!placedStages.length) return;
    activeStageIdx = ((idx % placedStages.length) + placedStages.length) % placedStages.length;
    const current = placedStages[activeStageIdx];
    if (!current) return;
    const world = get("world");
    const activeId = current.stage.symbolId;
    const linked = new Set<string>([activeId]);
    for (const edge of world.querySelectorAll<SVGGElement>(".feature-edge")) {
      const from = edge.dataset["from"] ?? "";
      const to = edge.dataset["to"] ?? "";
      const hit = from === activeId || to === activeId;
      edge.classList.toggle("active", hit);
      edge.classList.toggle("dim", !hit);
      if (hit) {
        linked.add(from);
        linked.add(to);
      }
    }
    for (const card of world.querySelectorAll<HTMLElement>(".feature-stage")) {
      const id = card.dataset["symbol"] ?? "";
      card.classList.toggle("active", id === activeId);
      card.classList.toggle("neighbor", id !== activeId && linked.has(id));
      card.classList.toggle("dim", !linked.has(id));
    }
    if (glide) {
      actions.panToBox(current.x, current.y, current.w, current.h, 0.94);
    }
    updateTourBar();
  }

  function clearStageFocus() {
    const world = get("world");
    for (const edge of world.querySelectorAll<SVGGElement>(".feature-edge")) {
      edge.classList.remove("active", "dim");
    }
    for (const card of world.querySelectorAll<HTMLElement>(".feature-stage")) {
      card.classList.remove("active", "neighbor", "dim");
    }
  }

  function updateTourBar() {
    if (!openState || !activeMap || !placedStages.length) {
      tourBar.hidden = true;
      return;
    }
    tourBar.hidden = false;
    const current = placedStages[activeStageIdx];
    if (!current) return;
    const { stage } = current;

    const head = el("div", "tour-meta");
    head.append(
      el("span", "tour-step-pill", `Step ${activeStageIdx + 1} / ${placedStages.length}`),
      el("strong", "tour-title", `${stage.symbolName}()`),
      el("span", "tour-file", stage.modulePath),
    );
    const story = el("p", "tour-narrative", stage.narrative);

    const controls = el("div", "tour-controls");
    const prev = button(
      "Prev",
      () => {
        stopTour();
        highlightStage(activeStageIdx - 1, true);
      },
      "tour-btn",
      "back",
    );
    const play = button(
      playing ? "Pause" : "Play tour",
      () => {
        if (playing) {
          stopTour();
          return;
        }
        playing = true;
        highlightStage(activeStageIdx, true);
        tourTimer = window.setInterval(() => {
          if (activeStageIdx + 1 >= placedStages.length) {
            stopTour();
            clearStageFocus();
            actions.fit();
            return;
          }
          highlightStage(activeStageIdx + 1, true);
        }, 2600);
        updateTourBar();
      },
      playing ? "tour-btn primary active" : "tour-btn primary",
      playing ? "pause" : "play",
    );
    const next = button(
      "Next",
      () => {
        stopTour();
        highlightStage(activeStageIdx + 1, true);
      },
      "tour-btn",
      "arrow",
    );
    const overview = button(
      "Eagle eye",
      () => {
        stopTour();
        clearStageFocus();
        actions.fit();
      },
      "tour-btn",
      "fit",
    );
    const dive = button(
      "Logic ↘",
      () => {
        stopTour();
        actions.openLogic(stage.moduleId, stage.symbolId);
      },
      "tour-btn",
      "expand",
    );
    controls.append(prev, play, next, overview, dive);

    const topRow = el("div", "tour-top");
    topRow.append(head, controls);
    tourBar.replaceChildren(topRow, story);
  }

  function renderMap(map: FeatureMap) {
    stopTour();
    activeMap = map;
    activeStageIdx = 0;
    const laid = layoutFeatureMap(map);
    placedStages = laid.stages;

    actions.renderCustom((world) => {
      const layer = svg("svg", { class: "wires feature-wires", width: 1, height: 1 });

      for (const edge of map.edges) {
        const from = laid.byId.get(edge.from);
        const to = laid.byId.get(edge.to);
        if (!from || !to) continue;
        const goingRight = to.x > from.x;
        const sameCol = Math.abs(to.x - from.x) < 10;
        let d: string;
        let ex: number;
        let ey: number;
        let sx: number;
        let sy: number;
        let dir = 1;

        if (sameCol) {
          const goingDown = to.y >= from.y;
          sx = from.x + from.w / 2;
          sy = goingDown ? from.y + from.h : from.y;
          ex = to.x + to.w / 2;
          ey = goingDown ? to.y : to.y + to.h;
          const arcX = from.x - 38;
          d = `M${sx} ${sy} C${arcX} ${sy}, ${arcX} ${ey}, ${ex} ${ey + (goingDown ? -9 : 9)}`;
          dir = goingDown ? 2 : -2;
        } else {
          sx = goingRight ? from.x + from.w : from.x;
          sy = from.y + from.h / 2;
          ex = goingRight ? to.x : to.x + to.w;
          ey = to.y + to.h / 2;
          dir = goingRight ? 1 : -1;
          const bend = Math.max(54, Math.abs(ex - sx) * 0.45);
          d = `M${sx} ${sy} C${sx + dir * bend} ${sy}, ${ex - dir * bend} ${ey}, ${ex - dir * 9} ${ey}`;
        }

        const g = svg("g", {
          class: `feature-edge${edge.crossGroup ? " cross-group" : ""}`,
          "data-from": edge.from,
          "data-to": edge.to,
        });
        g.append(
          svg("path", { d, class: "fhalo" }),
          svg("path", { d, class: "fline" }),
          svg("circle", { cx: sx, cy: sy, r: 4, class: "fdot" }),
        );
        const arrowPath =
          dir === 2
            ? `M${ex} ${ey} l-5 -9 h10Z`
            : dir === -2
              ? `M${ex} ${ey} l-5 9 h10Z`
              : `M${ex} ${ey} l${-9 * dir} -5 v10Z`;
        g.append(svg("path", { d: arrowPath, class: "farrow" }));
        if (edge.count > 1) {
          const mx = (sx + ex) / 2;
          const my = (sy + ey) / 2;
          g.append(
            svg("rect", { x: mx - 13, y: my - 10, width: 26, height: 20, rx: 10, class: "fpill" }),
          );
          const lbl = svg("text", { x: mx, y: my + 4, "text-anchor": "middle", class: "ftext" });
          lbl.textContent = `${edge.count}×`;
          g.append(lbl);
        }
        layer.append(g);
      }

      world.replaceChildren(layer);

      // Aerial Command Banner above the feature topology.
      const banner = el("div", "feature-banner");
      banner.style.left = `${laid.bounds.x}px`;
      banner.style.top = `${laid.bounds.y}px`;
      banner.style.width = `${Math.max(520, laid.bounds.w)}px`;
      const bTitle = el("div", "feature-banner-head");
      bTitle.append(
        icon("compass"),
        el("h2", "", map.title),
        el("span", "feature-banner-summary", map.summary),
      );
      const bGroups = el("div", "feature-banner-groups");
      for (const gKey of map.groups) {
        const gName = basename(gKey);
        bGroups.append(el("span", `feature-district-pill ${category(gName)}`, gName));
      }
      if (map.gaps > 0) {
        bGroups.append(
          el(
            "span",
            "feature-gap-pill",
            `${map.gaps} external/dynamic ${map.gaps === 1 ? "boundary" : "boundaries"}`,
          ),
        );
      }
      banner.append(bTitle, bGroups);
      world.append(banner);

      laid.stages.forEach((placed, idx) => {
        const { stage } = placed;
        const gName = basename(stage.group);
        const tone = category(gName);
        const card = el("article", `feature-stage ${tone} role-${stage.role}`);
        card.style.left = `${placed.x}px`;
        card.style.top = `${placed.y}px`;
        card.style.width = `${placed.w}px`;
        card.style.height = `${placed.h}px`;
        card.dataset["symbol"] = stage.symbolId;
        card.dataset["enterKind"] = "function";
        card.dataset["enterId"] = stage.symbolId;
        card.dataset["enterLabel"] = `${stage.symbolName}()`;
        card.tabIndex = 0;

        const top = el("div", "feature-stage-top");
        top.append(
          el("span", "stage-order", String(stage.order)),
          el("span", `stage-role role-${stage.role}`, stageRoleLabel[stage.role]),
          el("span", `stage-district ${tone}`, gName),
        );

        const title = el("div", "feature-stage-name", `${stage.symbolName}()`);
        title.title = `${stage.symbolName} in ${stage.modulePath}`;
        const fileLine = el("div", "feature-stage-file", basename(stage.modulePath));
        fileLine.title = stage.modulePath;
        const desc = el("p", "feature-stage-story", stage.narrative);
        desc.title = stage.narrative;

        const foot = el("div", "feature-stage-actions");
        const metrics: string[] = [];
        if (stage.branches) metrics.push(`${stage.branches} if`);
        if (stage.calls.length) metrics.push(`${stage.calls.length} calls`);
        if (stage.throws) metrics.push("throws");
        foot.append(el("span", "stage-stats", metrics.join(" · ") || "direct"));
        const logicBtn = button("Logic ↘", () => {}, "stage-logic");
        logicBtn.onclick = (e) => {
          e.stopPropagation();
          stopTour();
          actions.openLogic(stage.moduleId, stage.symbolId);
        };
        const codeBtn = button("Code", () => {}, "stage-code");
        codeBtn.onclick = (e) => {
          e.stopPropagation();
          actions.inspectCode(stage.moduleId, stage.symbolId);
        };
        foot.append(logicBtn, codeBtn);

        card.append(top, title, fileLine, desc, foot);
        card.onclick = () => {
          stopTour();
          highlightStage(idx, true);
        };
        card.ondblclick = (e) => {
          e.stopPropagation();
          stopTour();
          actions.openLogic(stage.moduleId, stage.symbolId);
        };
        card.onkeydown = (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            stopTour();
            highlightStage(idx, true);
          }
        };
        world.append(card);
      });

      return laid.bounds;
    }, true);

    updateTourBar();
  }

  async function loadFeature(params: {
    readonly entry?: string;
    readonly query?: string;
    readonly title?: string;
  }) {
    if (!currentModel) return;
    req?.abort();
    const controller = new AbortController();
    req = controller;
    statusEl.textContent = "Mapping architectural flow…";
    try {
      const map = await featureMapQuery(currentModel, params, controller.signal);
      if (controller.signal.aborted || !openState) return;
      statusEl.textContent = map.summary;
      for (const item of listEl.querySelectorAll<HTMLButtonElement>(".feature-item")) {
        item.classList.toggle("selected", item.dataset["entry"] === map.entry);
      }
      renderMap(map);
    } catch (error) {
      if (controller.signal.aborted) return;
      statusEl.textContent = error instanceof Error ? error.message : "Could not map that feature.";
    }
  }

  function renderCatalog(data: FeatureCatalog) {
    listEl.replaceChildren();
    const workflows = data.features.filter((f) => f.source === "workflow");
    const entries = data.features.filter((f) => f.source === "entry");
    const appendGroup = (heading: string, items: typeof data.features) => {
      if (!items.length) return;
      listEl.append(el("h3", "feature-group-head", heading));
      for (const item of items) {
        const btn = el("button", "feature-item");
        btn.type = "button";
        btn.dataset["entry"] = item.entry;
        const head = el("div", "feature-item-head");
        head.append(
          el("span", "feature-item-title", item.title),
          el("span", `feature-item-pkg ${category(basename(item.group))}`, basename(item.group)),
        );
        const sub = el("div", "feature-item-sub", item.summary);
        btn.append(head, sub);
        btn.onclick = () => void loadFeature({ entry: item.entry, title: item.title });
        listEl.append(btn);
      }
    };
    appendGroup("Key Workflows", workflows);
    appendGroup("Entry Points & Core Hubs", entries);
    if (!data.features.length) {
      listEl.append(el("p", "feature-empty", "Type any function or file name above to map it."));
    }
  }

  async function open(model: Graph) {
    currentModel = model;
    openState = true;
    panel.hidden = false;
    toggle.setAttribute("aria-pressed", "true");
    workspace.classList.add("feature-mode");
    statusEl.textContent = "Discovering features…";
    if (input instanceof HTMLInputElement) input.value = "";

    req?.abort();
    const controller = new AbortController();
    req = controller;
    try {
      const data =
        catalog && catalog.revision === model.index.revision
          ? catalog
          : await featuresCatalog(model, controller.signal);
      if (controller.signal.aborted || !openState) return;
      catalog = data;
      renderCatalog(data);
      const first = data.features[0];
      if (first) {
        await loadFeature({ entry: first.entry, title: first.title });
      } else {
        statusEl.textContent = "Search any function or topic to map its flow.";
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      statusEl.textContent =
        error instanceof Error ? error.message : "Could not load feature catalog.";
    }
  }

  function close(notify = false) {
    if (!openState) return;
    req?.abort();
    stopTour();
    openState = false;
    activeMap = undefined;
    placedStages = [];
    panel.hidden = true;
    tourBar.hidden = true;
    toggle.setAttribute("aria-pressed", "false");
    workspace.classList.remove("feature-mode");
    if (notify) actions.onExit();
  }

  function submitQuery() {
    if (!(input instanceof HTMLInputElement)) return;
    const term = input.value.trim();
    if (!term) return;
    void loadFeature({ query: term });
  }

  runBtn.onclick = submitQuery;
  if (input instanceof HTMLInputElement) {
    input.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submitQuery();
      }
    };
  }
  get("exit-features").onclick = () => close(true);

  return {
    open,
    close,
    active: () => openState,
    clearCache() {
      catalog = undefined;
    },
  };
}
