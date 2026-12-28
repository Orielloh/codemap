import type { FeatureEvolution, FeatureEvolutionModule, PlatformFeature } from "@codemap/air";
import { type FeatureCatalog, featureEvolutionQuery, featuresCatalog } from "./data.js";
import type { DeepBounds } from "./deep-views.js";
import { button, category, el, get, icon, svg } from "./dom.js";
import { basename, type Graph } from "./graph.js";
import { layoutFeatureEvolution, type PlacedEvolutionModule } from "./logic-layout.js";

export interface FeaturePanelActions {
  renderCustom: (fn: (world: HTMLElement) => DeepBounds, refit?: boolean) => void;
  panToBox: (x: number, y: number, w: number, h: number, scale?: number) => void;
  fit: () => void;
  openFileLogic: (fileId: string) => void;
  inspectCode: (fileId: string) => void;
  onExit: () => void;
}

const stageLabel: Record<FeatureEvolutionModule["stage"], string> = {
  foundation: "FOUNDATION",
  evolution: "EVOLVES",
  final: "FINAL FEATURE",
};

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
  let activeEvo: FeatureEvolution | undefined;
  let placedModules: readonly PlacedEvolutionModule[] = [];
  let activeIdx = 0;
  let tourTimer: number | undefined;
  let playing = false;
  let req: AbortController | undefined;

  function stopTour() {
    window.clearInterval(tourTimer);
    tourTimer = undefined;
    playing = false;
    updateTourBar();
  }

  /** Computes all transitive upstream providers and downstream consumers of a module inside the feature. */
  function traceLineage(evo: FeatureEvolution, focusId: string) {
    const upstream = new Set<string>();
    const downstream = new Set<string>();
    const byId = new Map(evo.modules.map((m) => [m.moduleId, m]));

    const upQueue = [...(byId.get(focusId)?.importedFrom ?? [])];
    for (let i = 0; i < upQueue.length; i++) {
      const id = upQueue[i];
      if (!id || id === focusId || upstream.has(id)) continue;
      upstream.add(id);
      for (const next of byId.get(id)?.importedFrom ?? []) {
        if (!upstream.has(next)) upQueue.push(next);
      }
    }

    const downQueue = [...(byId.get(focusId)?.providesTo ?? [])];
    for (let i = 0; i < downQueue.length; i++) {
      const id = downQueue[i];
      if (!id || id === focusId || downstream.has(id)) continue;
      downstream.add(id);
      for (const next of byId.get(id)?.providesTo ?? []) {
        if (!downstream.has(next)) downQueue.push(next);
      }
    }

    return { upstream, downstream };
  }

  function highlightModule(idx: number, glide: boolean) {
    if (!placedModules.length || !activeEvo) return;
    activeIdx = ((idx % placedModules.length) + placedModules.length) % placedModules.length;
    const current = placedModules[activeIdx];
    if (!current) return;
    const world = get("world");
    const activeId = current.mod.moduleId;
    const { upstream, downstream } = traceLineage(activeEvo, activeId);

    for (const edge of world.querySelectorAll<SVGGElement>(".feature-edge")) {
      const from = edge.dataset["from"] ?? "";
      const to = edge.dataset["to"] ?? "";
      const isUp =
        (from === activeId ? false : upstream.has(from)) && (to === activeId || upstream.has(to));
      const isDown = (from === activeId || downstream.has(from)) && downstream.has(to);
      edge.classList.toggle("trace-up", isUp);
      edge.classList.toggle("active", isDown);
      edge.classList.toggle("dim", !isUp && !isDown);
    }
    for (const card of world.querySelectorAll<HTMLElement>(".feature-stage")) {
      const id = card.dataset["module"] ?? "";
      card.classList.toggle("active", id === activeId);
      card.classList.toggle("upstream", upstream.has(id));
      card.classList.toggle("neighbor", downstream.has(id));
      card.classList.toggle("dim", id !== activeId && !upstream.has(id) && !downstream.has(id));
    }
    if (glide) {
      actions.panToBox(current.x, current.y, current.w, current.h, 0.92);
    }
    updateTourBar();
  }

  function clearFocus() {
    const world = get("world");
    for (const edge of world.querySelectorAll<SVGGElement>(".feature-edge")) {
      edge.classList.remove("active", "trace-up", "dim");
    }
    for (const card of world.querySelectorAll<HTMLElement>(".feature-stage")) {
      card.classList.remove("active", "upstream", "neighbor", "dim");
    }
  }

  function updateTourBar() {
    if (!openState || !activeEvo || !placedModules.length) {
      tourBar.hidden = true;
      return;
    }
    tourBar.hidden = false;
    const current = placedModules[activeIdx];
    if (!current) return;
    const { mod } = current;

    const head = el("div", "tour-meta");
    head.append(
      el("span", "tour-step-pill", `Step ${activeIdx + 1} / ${placedModules.length}`),
      el("strong", "tour-title", basename(mod.path)),
      el("span", "tour-file", `${mod.folder}/`),
    );
    const story = el("p", "tour-narrative", mod.narrative);

    const controls = el("div", "tour-controls");
    const prev = button(
      "Prev",
      () => {
        stopTour();
        highlightModule(activeIdx - 1, true);
      },
      "tour-btn",
      "back",
    );
    const play = button(
      playing ? "Pause" : "Play evolution",
      () => {
        if (playing) {
          stopTour();
          return;
        }
        playing = true;
        highlightModule(activeIdx, true);
        tourTimer = window.setInterval(() => {
          if (activeIdx + 1 >= placedModules.length) {
            stopTour();
            clearFocus();
            actions.fit();
            return;
          }
          highlightModule(activeIdx + 1, true);
        }, 2500);
        updateTourBar();
      },
      playing ? "tour-btn primary active" : "tour-btn primary",
      playing ? "pause" : "play",
    );
    const next = button(
      "Next",
      () => {
        stopTour();
        highlightModule(activeIdx + 1, true);
      },
      "tour-btn",
      "arrow",
    );
    const overview = button(
      "Full feature",
      () => {
        stopTour();
        clearFocus();
        actions.fit();
      },
      "tour-btn",
      "fit",
    );
    const dive = button(
      "Internals ↘",
      () => {
        stopTour();
        actions.openFileLogic(mod.moduleId);
      },
      "tour-btn",
      "expand",
    );
    controls.append(prev, play, next, overview, dive);

    const topRow = el("div", "tour-top");
    topRow.append(head, controls);
    tourBar.replaceChildren(topRow, story);
  }

  function renderEvolution(evo: FeatureEvolution) {
    stopTour();
    activeEvo = evo;
    const laid = layoutFeatureEvolution(evo);
    placedModules = laid.modules;
    // Start tour bar highlighting the culminating Final Feature info while showing the full eagle-eye overview.
    activeIdx = Math.max(0, placedModules.length - 1);

    actions.renderCustom((world) => {
      const layer = svg("svg", { class: "wires feature-wires", width: 1, height: 1 });

      for (const edge of evo.edges) {
        const from = laid.byId.get(edge.from);
        const to = laid.byId.get(edge.to);
        if (!from || !to) continue;
        const goingRight = to.x > from.x;
        const sameCol = Math.abs(to.x - from.x) < 10;
        let d: string;
        let sx: number;
        let sy: number;
        let ex: number;
        let ey: number;
        let dir = 1;

        if (sameCol) {
          const goingDown = to.y >= from.y;
          sx = from.x + from.w / 2;
          sy = goingDown ? from.y + from.h : from.y;
          ex = to.x + to.w / 2;
          ey = goingDown ? to.y : to.y + to.h;
          const arcX = from.x - 36;
          d = `M${sx} ${sy} C${arcX} ${sy}, ${arcX} ${ey}, ${ex} ${ey + (goingDown ? -9 : 9)}`;
          dir = goingDown ? 2 : -2;
        } else {
          sx = goingRight ? from.x + from.w : from.x;
          sy = from.y + from.h / 2;
          ex = goingRight ? to.x : to.x + to.w;
          ey = to.y + to.h / 2;
          dir = goingRight ? 1 : -1;
          const bend = Math.max(54, Math.abs(ex - sx) * 0.44);
          d = `M${sx} ${sy} C${sx + dir * bend} ${sy}, ${ex - dir * bend} ${ey}, ${ex - dir * 9} ${ey}`;
        }

        const g = svg("g", {
          class: `feature-edge${edge.crossFolder ? " cross-group" : ""}`,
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

      world.replaceChildren();

      // 1. Physical Folder Swimlane Boundaries behind everything (guaranteed non-overlapping!).
      for (const lane of laid.lanes) {
        const box = el("section", `evo-lane${lane.folder.isFinalFolder ? " final-folder" : ""}`);
        box.style.left = `${lane.x}px`;
        box.style.top = `${lane.y}px`;
        box.style.width = `${lane.w}px`;
        box.style.height = `${lane.h}px`;
        const head = el("div", "evo-lane-head");
        head.append(
          icon("folder"),
          el("span", "evo-lane-path", `${lane.folder.path}/`),
          el(
            "span",
            "evo-lane-count",
            `${lane.folder.moduleCount} ${lane.folder.moduleCount === 1 ? "file" : "files"}`,
          ),
        );
        if (lane.folder.isFinalFolder) {
          head.append(el("span", "evo-lane-final-tag", "FEATURE DESTINATION"));
        }
        box.append(head);
        world.append(box);
      }

      // 2. Luminous SVG Supply Flow Wires on top of lanes, behind cards.
      world.append(layer);

      // 3. Eagle-Eye Feature Banner at top.
      const banner = el("div", "feature-banner");
      banner.style.left = "0px";
      banner.style.top = `${laid.bannerY}px`;
      banner.style.width = `${laid.bounds.w}px`;
      const bTitle = el("div", "feature-banner-head");
      bTitle.append(
        icon("compass"),
        el("h2", "", evo.title),
        el("span", "feature-banner-summary", evo.summary),
      );
      const bGroups = el("div", "feature-banner-groups");
      for (const f of evo.folders) {
        const pill = el(
          "span",
          `feature-district-pill ${category(f.name)}`,
          `${f.path}/ (${f.moduleCount})`,
        );
        bGroups.append(pill);
      }
      if (evo.truncated) {
        bGroups.append(el("span", "feature-gap-pill", "Showing closest 48 upstream modules"));
      }
      banner.append(bTitle, bGroups);
      world.append(banner);

      // 4. Left-to-Right Evolution Column Progression Headers.
      for (const col of laid.columns) {
        const hdr = el("div", `evo-col-head${col.isFinal ? " final" : ""}`);
        hdr.style.left = `${col.x}px`;
        hdr.style.top = `${col.y}px`;
        hdr.style.width = `${col.w}px`;
        hdr.textContent = col.label;
        world.append(hdr);
      }

      // 5. Evolution Module Cards (strictly left -> right, Final Feature furthest right!).
      laid.modules.forEach((placed, idx) => {
        const { mod } = placed;
        const gName = basename(mod.group);
        const tone = category(gName);
        const stageClass =
          mod.stage === "final"
            ? "role-entry final-feature"
            : mod.stage === "foundation"
              ? "role-leaf"
              : "role-orchestrator";
        const card = el("article", `feature-stage ${tone} ${stageClass}`);
        card.style.left = `${placed.x}px`;
        card.style.top = `${placed.y}px`;
        card.style.width = `${placed.w}px`;
        card.style.height = `${placed.h}px`;
        card.dataset["module"] = mod.moduleId;
        card.dataset["enterKind"] = "file";
        card.dataset["enterId"] = mod.moduleId;
        card.dataset["enterLabel"] = basename(mod.path);
        card.tabIndex = 0;

        const top = el("div", "feature-stage-top");
        top.append(
          el("span", "stage-order", String(mod.order)),
          el("span", `stage-role stage-${mod.stage}`, stageLabel[mod.stage]),
          el("span", `stage-district ${tone}`, mod.roleLabel),
        );

        const title = el("div", "feature-stage-name", basename(mod.path));
        title.title = mod.path;
        const symLine = el(
          "div",
          "feature-stage-file",
          mod.primarySymbols.length ? mod.primarySymbols.slice(0, 3).join(", ") : `${mod.folder}/`,
        );
        const desc = el("p", "feature-stage-story", mod.narrative);
        desc.title = mod.narrative;

        const foot = el("div", "feature-stage-actions");
        const flowStats =
          mod.stage === "final"
            ? `${mod.importedFrom.length} direct inputs`
            : `${mod.importedFrom.length} in · ${mod.providesTo.length} out`;
        foot.append(el("span", "stage-stats", flowStats));
        const logicBtn = button("Internals ↘", () => {}, "stage-logic");
        logicBtn.onclick = (e) => {
          e.stopPropagation();
          stopTour();
          actions.openFileLogic(mod.moduleId);
        };
        const codeBtn = button("Code", () => {}, "stage-code");
        codeBtn.onclick = (e) => {
          e.stopPropagation();
          actions.inspectCode(mod.moduleId);
        };
        foot.append(logicBtn, codeBtn);

        card.append(top, title, symLine, desc, foot);
        card.onclick = () => {
          stopTour();
          highlightModule(idx, true);
        };
        card.ondblclick = (e) => {
          e.stopPropagation();
          stopTour();
          actions.openFileLogic(mod.moduleId);
        };
        card.onkeydown = (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            stopTour();
            highlightModule(idx, true);
          }
        };
        world.append(card);
      });

      return laid.bounds;
    }, true);

    updateTourBar();
  }

  async function loadEvolution(params: {
    readonly moduleId?: string;
    readonly entry?: string;
    readonly query?: string;
    readonly title?: string;
  }) {
    if (!currentModel) return;
    req?.abort();
    const controller = new AbortController();
    req = controller;
    statusEl.textContent = "Tracing feature evolution…";
    try {
      const evo = await featureEvolutionQuery(currentModel, params, controller.signal);
      if (controller.signal.aborted || !openState) return;
      statusEl.textContent = evo.summary;
      for (const item of listEl.querySelectorAll<HTMLButtonElement>(".feature-item")) {
        item.classList.toggle("selected", item.dataset["module"] === evo.rootModuleId);
      }
      renderEvolution(evo);
    } catch (error) {
      if (controller.signal.aborted) return;
      statusEl.textContent = error instanceof Error ? error.message : "Could not map that feature.";
    }
  }

  function renderCatalog(items: readonly PlatformFeature[], filterTerm = "") {
    listEl.replaceChildren();
    const term = filterTerm.trim().toLowerCase();
    const visible = term
      ? items.filter(
          (f) =>
            f.title.toLowerCase().includes(term) ||
            f.filePath.toLowerCase().includes(term) ||
            f.summary.toLowerCase().includes(term),
        )
      : items;

    const surfaces = visible.filter((f) => f.category === "surface");
    const workflows = visible.filter((f) => f.category === "workflow");
    const capabilities = visible.filter((f) => f.category === "capability");

    const appendGroup = (heading: string, groupItems: readonly PlatformFeature[]) => {
      if (!groupItems.length) return;
      listEl.append(el("h3", "feature-group-head", `${heading} (${groupItems.length})`));
      for (const item of groupItems) {
        const btn = el("button", "feature-item");
        btn.type = "button";
        btn.dataset["module"] = item.moduleId;
        if (activeEvo && activeEvo.rootModuleId === item.moduleId) btn.classList.add("selected");
        const head = el("div", "feature-item-head");
        head.append(
          el("span", "feature-item-title", item.title),
          el("span", `feature-item-pkg ${category(basename(item.group))}`, basename(item.group)),
        );
        const sub = el(
          "div",
          "feature-item-sub",
          `${item.upstreamCount} upstream · ${item.folderCount} ${item.folderCount === 1 ? "folder" : "folders"} → ${basename(item.filePath)}`,
        );
        sub.title = item.summary;
        btn.append(head, sub);
        btn.onclick = () =>
          void loadEvolution({
            moduleId: item.moduleId,
            title: item.title,
          });
        listEl.append(btn);
      }
    };

    appendGroup("Platform Features", surfaces);
    appendGroup("Workflows", workflows);
    appendGroup("Core Capabilities", capabilities);
    if (!visible.length) {
      listEl.append(
        el("p", "feature-empty", "Press Enter or click Map to trace any file or symbol."),
      );
    }
  }

  async function open(
    model: Graph,
    initial?: { readonly moduleId: string; readonly title?: string },
  ) {
    currentModel = model;
    openState = true;
    panel.hidden = false;
    toggle.setAttribute("aria-pressed", "true");
    workspace.classList.add("feature-mode");
    statusEl.textContent = "Discovering platform features…";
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
      renderCatalog(data.features);
      if (initial) {
        await loadEvolution({
          moduleId: initial.moduleId,
          ...(initial.title ? { title: initial.title } : {}),
        });
      } else {
        const first = data.features[0];
        if (first) {
          await loadEvolution({ moduleId: first.moduleId, title: first.title });
        } else {
          statusEl.textContent = "Type any feature or file name to map its evolution.";
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      statusEl.textContent =
        error instanceof Error ? error.message : "Could not load platform features.";
    }
  }

  function close(notify = false) {
    if (!openState) return;
    req?.abort();
    stopTour();
    openState = false;
    activeEvo = undefined;
    placedModules = [];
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
    void loadEvolution({ query: term });
  }

  runBtn.onclick = submitQuery;
  if (input instanceof HTMLInputElement) {
    input.oninput = () => {
      if (catalog) renderCatalog(catalog.features, input.value);
    };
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
    currentEvolution: () => activeEvo,
    clearCache() {
      catalog = undefined;
    },
  };
}
