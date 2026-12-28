import {
  type CapabilityLayer,
  type CapabilityModule,
  capabilityLayerLabels,
  type FeatureEvolution,
  type FeatureEvolutionModule,
  type PlatformFeature,
  type ProductCapabilityMap,
  type ProductCapabilitySummary,
} from "@codemap/air";
import {
  capabilitiesCatalog,
  capabilityMapQuery,
  type FeatureCatalog,
  featureEvolutionQuery,
  featuresCatalog,
} from "./data.js";
import type { DeepBounds } from "./deep-views.js";
import { button, category, el, get, icon, skeletonRows, svg } from "./dom.js";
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
  let capabilities: readonly ProductCapabilitySummary[] = [];
  let sidebarTab: "capabilities" | "scripts" = "capabilities";
  let activeEvo: FeatureEvolution | undefined;
  let activeStory: ProductCapabilityMap | undefined;
  let storyBuildCursor = 1;
  let storyShowAll = false;
  let storyCardBoxes = new Map<string, { x: number; y: number; w: number; h: number }>();
  let placedModules: readonly PlacedEvolutionModule[] = [];
  let activeIdx = 0;
  let savedRevision = "";
  let savedScrollTop = 0;
  let tourTimer: number | undefined;
  let playing = false;
  let req: AbortController | undefined;

  function stopTour() {
    window.clearInterval(tourTimer);
    tourTimer = undefined;
    playing = false;
    if (activeStory) updateStoryBar();
    else updateTourBar();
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

  const layerShort: Readonly<Record<CapabilityLayer, string>> = {
    database: "DB",
    core: "CORE",
    agent: "AGENT",
    api: "API",
    ui: "UI",
  };

  function updateStoryVisuals(glide: boolean) {
    if (!activeStory) return;
    const world = get("world");
    const limit = storyShowAll ? activeStory.modules.length : storyBuildCursor;
    const currentMod =
      activeStory.modules[Math.max(0, Math.min(limit - 1, activeStory.modules.length - 1))];
    const builtIds = new Set(
      activeStory.modules.filter((m) => m.buildStep <= limit).map((m) => m.moduleId),
    );

    for (const card of world.querySelectorAll<HTMLElement>(".cap-card")) {
      const step = Number(card.dataset["step"] ?? "1");
      const id = card.dataset["module"] ?? "";
      card.classList.toggle("built", step <= limit);
      card.classList.toggle("current", !storyShowAll && currentMod?.moduleId === id);
      card.classList.toggle("upcoming", step > limit);
    }
    for (const edge of world.querySelectorAll<SVGGElement>(".cap-edge")) {
      const from = edge.dataset["from"] ?? "";
      const to = edge.dataset["to"] ?? "";
      const active = builtIds.has(from) && builtIds.has(to);
      edge.classList.toggle("built", active);
      edge.classList.toggle("upcoming", !active);
    }

    if (glide && !storyShowAll && currentMod) {
      const box = storyCardBoxes.get(currentMod.moduleId);
      if (box) actions.panToBox(box.x, box.y, box.w, box.h, 0.94);
    }
    updateStoryBar();
  }

  function updateStoryBar() {
    if (!openState || !activeStory?.modules.length) {
      if (!activeEvo) tourBar.hidden = true;
      return;
    }
    tourBar.hidden = false;
    const total = activeStory.modules.length;
    const idx = Math.max(0, Math.min(total - 1, (storyShowAll ? total : storyBuildCursor) - 1));
    const mod: CapabilityModule | undefined = activeStory.modules[idx];
    if (!mod) return;

    const head = el("div", "tour-meta");
    head.append(
      el(
        "span",
        "tour-step-pill",
        storyShowAll ? `Full Feature (${total})` : `Build Step ${mod.buildStep} / ${total}`,
      ),
      el("span", `cap-layer-pill ${mod.layer}`, capabilityLayerLabels[mod.layer]),
      el("strong", "tour-title", basename(mod.path)),
      el("span", "tour-file", `${mod.folder}/`),
    );
    const storyText = el("p", "tour-narrative", mod.narration);

    const controls = el("div", "tour-controls");
    const prevBtn = button(
      "← Prev",
      () => {
        stopTour();
        storyShowAll = false;
        storyBuildCursor = Math.max(1, storyBuildCursor - 1);
        updateStoryVisuals(true);
      },
      "tour-btn",
    );
    prevBtn.disabled = !storyShowAll && storyBuildCursor <= 1;

    const playBtn = button(
      playing ? "Pause" : "Auto-Build",
      () => {
        if (playing) {
          stopTour();
          return;
        }
        storyShowAll = false;
        if (storyBuildCursor >= total) storyBuildCursor = 1;
        playing = true;
        updateStoryVisuals(true);
        tourTimer = window.setInterval(() => {
          if (!activeStory || storyBuildCursor >= activeStory.modules.length) {
            stopTour();
            return;
          }
          storyBuildCursor += 1;
          updateStoryVisuals(true);
        }, 3200);
      },
      playing ? "tour-btn primary" : "tour-btn",
    );

    const nextBtn = button(
      "Next →",
      () => {
        stopTour();
        storyShowAll = false;
        storyBuildCursor = Math.min(total, storyBuildCursor + 1);
        updateStoryVisuals(true);
      },
      "tour-btn primary",
    );
    nextBtn.disabled = !storyShowAll && storyBuildCursor >= total;

    const modeBtn = button(
      storyShowAll ? "Build from 0" : "Show all",
      () => {
        stopTour();
        storyShowAll = !storyShowAll;
        if (!storyShowAll) storyBuildCursor = 1;
        updateStoryVisuals(!storyShowAll);
        if (storyShowAll) actions.fit();
      },
      "tour-btn",
    );

    const logicBtn = button(
      "Logic →",
      () => {
        stopTour();
        actions.openFileLogic(mod.moduleId);
      },
      "tour-btn",
    );

    controls.append(prevBtn, playBtn, nextBtn, modeBtn, logicBtn);
    const topRow = el("div", "tour-top");
    topRow.append(head, controls);
    tourBar.replaceChildren(topRow, storyText);
  }

  function renderCapabilityStory(story: ProductCapabilityMap) {
    stopTour();
    activeEvo = undefined;
    placedModules = [];
    activeStory = story;
    storyShowAll = !story.buildFromScratch;
    storyBuildCursor = story.buildFromScratch ? 1 : story.modules.length;
    storyCardBoxes = new Map();
    statusEl.textContent = `${story.title} · ${story.summary}`;

    const colW = 264;
    const colGap = 78;
    const cardH = 104;
    const rowGap = 22;
    const padX = 48;
    const padTop = 98;
    const colTop = 148;

    const layers = story.layers.length ? story.layers : (["core"] as readonly CapabilityLayer[]);
    const byLayer = new Map<CapabilityLayer, CapabilityModule[]>();
    for (const l of layers) byLayer.set(l, []);
    for (const m of story.modules) {
      const list = byLayer.get(m.layer) ?? [];
      list.push(m);
      byLayer.set(m.layer, list);
    }

    let maxRows = 1;
    for (const list of byLayer.values()) maxRows = Math.max(maxRows, list.length);
    const totalW = padX * 2 + layers.length * colW + Math.max(0, layers.length - 1) * colGap;
    const totalH = colTop + maxRows * (cardH + rowGap) + 84;

    actions.renderCustom((world) => {
      world.replaceChildren();
      // Header banner inside the isolated Feature Canvas
      const banner = el("div", "cap-banner");
      banner.style.left = `${padX}px`;
      banner.style.top = "20px";
      banner.style.width = `${Math.max(460, totalW - padX * 2)}px`;
      banner.append(
        el(
          "span",
          "cap-banner-tag",
          story.source === "agent-curated" ? "AGENT FEATURE STORY" : "PRODUCT FEATURE",
        ),
        el("strong", "cap-banner-title", story.title),
        el("span", "cap-banner-sub", story.summary),
      );
      world.append(banner);

      // Layer columns (left -> right: Database -> Core -> Agent -> API -> UI)
      layers.forEach((layer, colIdx) => {
        const x = padX + colIdx * (colW + colGap);
        const colFrame = el("div", `cap-column ${layer}`);
        colFrame.style.left = `${x - 14}px`;
        colFrame.style.top = `${padTop}px`;
        colFrame.style.width = `${colW + 28}px`;
        colFrame.style.height = `${totalH - padTop - 36}px`;
        const colHead = el("div", "cap-col-head");
        colHead.append(
          el("span", `cap-layer-pill ${layer}`, layerShort[layer]),
          el("strong", "", capabilityLayerLabels[layer]),
        );
        colFrame.append(colHead);
        world.append(colFrame);

        const mods = byLayer.get(layer) ?? [];
        mods.forEach((mod, rowIdx) => {
          const y = colTop + rowIdx * (cardH + rowGap);
          storyCardBoxes.set(mod.moduleId, { x, y, w: colW, h: cardH });
        });
      });

      // SVG layer for solid static imports + colored dashed runtime seams
      const layerSvg = svg("svg", {
        class: "cap-edges",
        width: totalW,
        height: totalH,
        viewBox: `0 0 ${totalW} ${totalH}`,
      });
      const defs = svg("defs");
      for (const [id, fill] of [
        ["cap-arrow-import", "#2563eb"],
        ["cap-arrow-http", "#059669"],
        ["cap-arrow-database", "#d97706"],
        ["cap-arrow-ipc", "#7c3aed"],
        ["cap-arrow-process", "#dc2626"],
      ] as const) {
        const marker = svg("marker", {
          id,
          viewBox: "0 0 10 10",
          refX: 8,
          refY: 5,
          markerWidth: 7,
          markerHeight: 7,
          orient: "auto-start-reverse",
        });
        marker.append(svg("path", { d: "M 0 1.5 L 8.5 5 L 0 8.5 z", fill }));
        defs.append(marker);
      }
      layerSvg.append(defs);

      for (const edge of story.edges) {
        const a = storyCardBoxes.get(edge.from);
        const b = storyCardBoxes.get(edge.to);
        if (!a || !b) continue;
        const g = svg("g", { class: `cap-edge kind-${edge.kind}` });
        g.dataset["from"] = edge.from;
        g.dataset["to"] = edge.to;

        const sameCol = Math.abs(a.x - b.x) < 10;
        let dPath: string;
        let lx: number;
        let ly: number;
        if (sameCol) {
          const x1 = a.x + a.w;
          const y1 = a.y + a.h / 2;
          const y2 = b.y + b.h / 2;
          const cx = x1 + 32;
          dPath = `M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x1} ${y2}`;
          lx = cx + 6;
          ly = (y1 + y2) / 2;
        } else {
          const leftToRight = a.x < b.x;
          const x1 = leftToRight ? a.x + a.w : a.x;
          const x2 = leftToRight ? b.x : b.x + b.w;
          const y1 = a.y + a.h / 2;
          const y2 = b.y + b.h / 2;
          const mid = (x1 + x2) / 2;
          dPath = `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
          lx = mid;
          ly = (y1 + y2) / 2 - 7;
        }

        const p = svg("path", {
          class: "cap-line",
          d: dPath,
          "marker-end": `url(#cap-arrow-${edge.kind})`,
        });
        g.append(p);
        if (edge.kind !== "import") {
          const lbl = svg("text", { class: "cap-edge-label", x: lx, y: ly });
          lbl.textContent = edge.label.slice(0, 28);
          g.append(lbl);
        }
        layerSvg.append(g);
      }
      world.append(layerSvg);

      // Interactive module cards
      for (const mod of story.modules) {
        const box = storyCardBoxes.get(mod.moduleId);
        if (!box) continue;
        const card = el("div", `cap-card ${mod.layer}`);
        card.dataset["module"] = mod.moduleId;
        card.dataset["step"] = String(mod.buildStep);
        card.style.left = `${box.x}px`;
        card.style.top = `${box.y}px`;
        card.style.width = `${box.w}px`;
        card.style.minHeight = `${box.h}px`;

        const top = el("div", "cap-card-top");
        top.append(
          el("span", "cap-step-num", `#${mod.buildStep}`),
          el("strong", "cap-card-name", basename(mod.path)),
        );
        const pathLine = el("div", "cap-card-folder", mod.folder);
        const desc = el("div", "cap-card-note", mod.narration);
        const foot = el("div", "cap-card-foot");
        const logicBtn = button(
          "Logic →",
          () => actions.openFileLogic(mod.moduleId),
          "cap-mini-btn",
        );
        const codeBtn = button("Code", () => actions.inspectCode(mod.moduleId), "cap-mini-btn");
        foot.append(logicBtn, codeBtn);
        card.append(top, pathLine, desc, foot);
        card.onclick = (ev) => {
          if ((ev.target as HTMLElement).closest("button")) return;
          stopTour();
          storyShowAll = false;
          storyBuildCursor = mod.buildStep;
          updateStoryVisuals(false);
        };
        world.append(card);
      }

      return { x: 0, y: 0, w: totalW, h: totalH };
    }, true);

    updateStoryVisuals(false);
  }

  async function loadCapability(params: { readonly id?: string; readonly query?: string }) {
    if (!currentModel) return;
    req?.abort();
    const controller = new AbortController();
    req = controller;
    statusEl.textContent = "Mapping product feature…";
    get("world").classList.add("loading-dim");
    try {
      const story = await capabilityMapQuery(currentModel, params, controller.signal);
      if (controller.signal.aborted || !openState) return;
      for (const item of listEl.querySelectorAll<HTMLButtonElement>(".feature-item")) {
        item.classList.toggle("selected", item.dataset["cap"] === story.id);
      }
      renderCapabilityStory(story);
    } catch (error) {
      if (controller.signal.aborted) return;
      statusEl.textContent = error instanceof Error ? error.message : "Could not map that feature.";
    } finally {
      get("world").classList.remove("loading-dim");
    }
  }

  function renderSidebar(filterTerm = "") {
    listEl.replaceChildren();
    const switchRow = el("div", "feature-mode-tabs");
    const capTab = button(
      `Product Features (${capabilities.length})`,
      () => {
        sidebarTab = "capabilities";
        renderSidebar(input instanceof HTMLInputElement ? input.value : "");
      },
      sidebarTab === "capabilities" ? "feature-mode-tab active" : "feature-mode-tab",
    );
    const scriptTab = button(
      `Entry Scripts (${catalog?.features.length ?? 0})`,
      () => {
        sidebarTab = "scripts";
        renderSidebar(input instanceof HTMLInputElement ? input.value : "");
      },
      sidebarTab === "scripts" ? "feature-mode-tab active" : "feature-mode-tab",
    );
    switchRow.append(capTab, scriptTab);
    listEl.append(switchRow);

    if (sidebarTab === "capabilities") {
      const term = filterTerm.trim().toLowerCase();
      const visible = term
        ? capabilities.filter(
            (c) => c.title.toLowerCase().includes(term) || c.summary.toLowerCase().includes(term),
          )
        : capabilities;
      if (!visible.length) {
        listEl.append(
          el(
            "p",
            "feature-empty",
            "Type any domain name (e.g. review, billing, auth) and press Enter to isolate that feature across all layers.",
          ),
        );
        return;
      }
      for (const cap of visible) {
        const btn = el("button", "feature-item");
        btn.type = "button";
        btn.dataset["cap"] = cap.id;
        if (activeStory?.id === cap.id) btn.classList.add("selected");
        const head = el("div", "feature-item-head");
        head.append(
          el("span", "feature-item-title", cap.title),
          el("span", "cap-count-tag", `${cap.moduleCount} files`),
        );
        const pillRow = el("div", "cap-pill-row");
        for (const l of cap.layers) {
          pillRow.append(el("span", `cap-layer-pill ${l}`, layerShort[l]));
        }
        if (cap.seamCount > 0) {
          pillRow.append(el("span", "cap-seam-tag", `${cap.seamCount} seams`));
        }
        const sub = el("div", "feature-item-sub", cap.summary);
        btn.append(head, pillRow, sub);
        btn.onclick = () => void loadCapability({ id: cap.id });
        listEl.append(btn);
      }
      return;
    }

    if (catalog) renderScriptCatalog(catalog.features, filterTerm);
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
    activeStory = undefined;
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

  function renderScriptCatalog(items: readonly PlatformFeature[], filterTerm = "") {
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
    const sameRev = savedRevision === model.index.revision;
    currentModel = model;
    savedRevision = model.index.revision;
    openState = true;
    panel.hidden = false;
    toggle.setAttribute("aria-pressed", "true");
    workspace.classList.add("feature-mode");

    // IDE-style instant restore: if returning to Features on the same revision without a new target,
    // restore the exact feature, build step, sidebar tab, and scroll position in 0ms!
    if (!initial && sameRev && (activeStory || activeEvo)) {
      renderSidebar(input instanceof HTMLInputElement ? input.value : "");
      listEl.scrollTop = savedScrollTop;
      if (activeStory) {
        const prevStep = storyBuildCursor;
        const prevAll = storyShowAll;
        renderCapabilityStory(activeStory);
        storyBuildCursor = prevStep;
        storyShowAll = prevAll;
        updateStoryVisuals(false);
      } else if (activeEvo) {
        const prevIdx = activeIdx;
        renderEvolution(activeEvo);
        highlightModule(prevIdx, false);
      }
      return;
    }

    if (!sameRev) {
      activeStory = undefined;
      activeEvo = undefined;
      placedModules = [];
      savedScrollTop = 0;
    }

    statusEl.textContent = "Loading features…";
    if (input instanceof HTMLInputElement) input.value = "";
    if (!capabilities.length && !catalog) {
      listEl.replaceChildren(skeletonRows(6));
    }

    req?.abort();
    const controller = new AbortController();
    req = controller;
    try {
      const [data, caps] = await Promise.all([
        catalog && catalog.revision === model.index.revision
          ? Promise.resolve(catalog)
          : featuresCatalog(model, controller.signal),
        capabilities.length > 0 && sameRev
          ? Promise.resolve(capabilities)
          : capabilitiesCatalog(model, controller.signal).catch(() => []),
      ]);
      if (controller.signal.aborted || !openState) return;
      catalog = data;
      capabilities = caps;
      sidebarTab = initial ? "scripts" : caps.length > 0 ? "capabilities" : "scripts";
      renderSidebar();
      if (initial) {
        await loadEvolution({
          moduleId: initial.moduleId,
          ...(initial.title ? { title: initial.title } : {}),
        });
      } else if (caps[0]) {
        await loadCapability({ id: caps[0].id });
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

  function openStory(model: Graph, story: ProductCapabilityMap) {
    currentModel = model;
    openState = true;
    panel.hidden = false;
    toggle.setAttribute("aria-pressed", "true");
    workspace.classList.add("feature-mode");
    sidebarTab = "capabilities";
    renderSidebar();
    renderCapabilityStory(story);
    // Hydrate sidebar feature catalog in background so the list never stays empty on live stories.
    if (capabilities.length === 0 || catalog?.revision !== model.index.revision) {
      const bg = new AbortController();
      void Promise.all([
        featuresCatalog(model, bg.signal).catch(() => undefined),
        capabilitiesCatalog(model, bg.signal).catch(() => undefined),
      ]).then(([data, caps]) => {
        if (!openState || currentModel !== model) return;
        if (data) catalog = data;
        if (caps?.length) capabilities = caps;
        renderSidebar();
      });
    }
  }

  function close(notify = false) {
    if (!openState) return;
    req?.abort();
    stopTour();
    savedScrollTop = listEl.scrollTop;
    openState = false;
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
    if (sidebarTab === "capabilities") void loadCapability({ query: term });
    else void loadEvolution({ query: term });
  }

  runBtn.onclick = submitQuery;
  if (input instanceof HTMLInputElement) {
    input.oninput = () => {
      renderSidebar(input.value);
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
    openStory,
    close,
    active: () => openState,
    currentEvolution: () => activeEvo,
    currentStory: () => activeStory,
    clearCache() {
      savedRevision = "";
      savedScrollTop = 0;
      activeEvo = undefined;
      activeStory = undefined;
      placedModules = [];
      catalog = undefined;
      capabilities = [];
    },
  };
}
