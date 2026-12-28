import {
  type ArchitectureBlueprint,
  type BuildSequence,
  type BuildStep,
  blueprintToBuildSequence,
  buildAreaFileOrder,
  buildFeatureBuildOrder,
  buildFunctionOrder,
  buildSystemOrder,
  type ChallengeResult,
  discoverPlatformFeatures,
  evaluateChallengePick,
  type PlatformFeature,
} from "@codemap/air";
import { blueprintStudio } from "./blueprint-view.js";
import { type FileLogicData, fileLogic } from "./data.js";
import type { DeepBounds } from "./deep-views.js";
import { button, el, get, svg } from "./dom.js";
import { basename, type Graph } from "./graph.js";

export interface BuildPanelActions {
  renderCustom: (fn: (world: HTMLElement) => DeepBounds, refit?: boolean) => void;
  panToBox: (x: number, y: number, w: number, h: number, scale?: number) => void;
  fit: () => void;
  openFunctionFlowchart: (fileId: string, symbolId: string) => void;
  inspectCode: (fileId: string) => void;
  onExit: () => void;
}

type BuildScope =
  | { readonly kind: "system" }
  | { readonly kind: "area"; readonly groupKey: string; readonly label: string }
  | { readonly kind: "feature"; readonly moduleId: string; readonly title: string }
  | { readonly kind: "blueprint"; readonly blueprint: ArchitectureBlueprint }
  | {
      readonly kind: "file";
      readonly fileId: string;
      readonly label: string;
      readonly parentArea?: { readonly groupKey: string; readonly label: string };
    };

export function buildPanel(actions: BuildPanelActions) {
  const panel = get("build-panel");
  const toggle = get("build");
  const body = get("build-body");
  const reconstructTabBtn = get("build-tab-reconstruct");
  const blueprintTabBtn = get("build-tab-blueprint");

  let openState = false;
  let activeTab: "reconstruct" | "blueprint" = "reconstruct";
  let currentModel: Graph | undefined;
  let features: readonly PlatformFeature[] = [];
  let scope: BuildScope = { kind: "system" };
  let sequence: BuildSequence | undefined;
  let builtOrder: string[] = [];
  let selectedId: string | undefined;
  let challengeMode = false;
  let challengeStreak = 0;
  let challengeAttempts = 0;
  let challengeCorrect = 0;
  let lastFeedback: ChallengeResult | undefined;
  let wrongFlashId: string | undefined;
  let playing = false;
  let playTimer: number | undefined;
  let req: AbortController | undefined;
  const placedBoxes = new Map<string, { x: number; y: number; w: number; h: number }>();

  function stopPlay() {
    window.clearInterval(playTimer);
    playTimer = undefined;
    playing = false;
  }

  function builtSet() {
    return new Set(builtOrder);
  }

  const studio = blueprintStudio({
    body,
    renderCustom: actions.renderCustom,
    fit: actions.fit,
    inspectCode: actions.inspectCode,
    onStepBlueprint(bp) {
      activeTab = "reconstruct";
      reconstructTabBtn.setAttribute("aria-pressed", "true");
      blueprintTabBtn.setAttribute("aria-pressed", "false");
      studio.deactivate();
      loadScope({ kind: "blueprint", blueprint: bp });
    },
  });

  function setTab(next: "reconstruct" | "blueprint") {
    activeTab = next;
    reconstructTabBtn.setAttribute("aria-pressed", String(next === "reconstruct"));
    blueprintTabBtn.setAttribute("aria-pressed", String(next === "blueprint"));
    stopPlay();
    if (next === "reconstruct") {
      studio.deactivate();
      if (!sequence && currentModel) {
        loadScope({ kind: "system" });
      } else {
        renderAll(true);
      }
    } else if (currentModel) {
      studio.activate(currentModel);
    }
  }

  reconstructTabBtn.onclick = () => setTab("reconstruct");
  blueprintTabBtn.onclick = () => setTab("blueprint");

  function drawCanvas(refit: boolean) {
    if (!sequence || !openState) return;
    const seq = sequence;
    const built = builtSet();
    const latestId = builtOrder.at(-1);

    // Group steps into left-to-right layer columns (splitting large layers into max 6 rows/subcol).
    const layers = new Map<number, BuildStep[]>();
    for (const s of seq.steps) {
      const list = layers.get(s.layer) ?? [];
      list.push(s);
      layers.set(s.layer, list);
    }

    const cardW = 248;
    const cardH = 104;
    const colGap = 96;
    const subColGap = 24;
    const rowGap = 22;
    const headerY = -44;
    const maxPerCol = 6;

    placedBoxes.clear();
    const colHeaders: { x: number; y: number; w: number; label: string; isFinal: boolean }[] = [];
    let cursorX = 0;
    let minX = 0;
    let minY = headerY;
    let maxX = cardW;
    let maxY = cardH;

    const sortedLayers = [...layers.keys()].sort((a, b) => a - b);
    sortedLayers.forEach((layerNum, idx) => {
      const items = layers.get(layerNum) ?? [];
      const subCols = Math.max(1, Math.ceil(items.length / maxPerCol));
      const groupW = subCols * cardW + (subCols - 1) * subColGap;
      const isFirst = idx === 0;
      const isFinal = idx === sortedLayers.length - 1 && sortedLayers.length > 1;
      const colLabel = isFirst
        ? "Layer 1 · Start here"
        : isFinal
          ? `Layer ${layerNum + 1} · Final`
          : `Layer ${layerNum + 1}`;
      colHeaders.push({ x: cursorX, y: headerY, w: groupW, label: colLabel, isFinal });

      for (let sc = 0; sc < subCols; sc++) {
        const slice = items.slice(sc * maxPerCol, (sc + 1) * maxPerCol);
        const colH = slice.length * cardH + Math.max(0, slice.length - 1) * rowGap;
        let y = Math.max(12, 260 - colH / 2);
        const x = cursorX + sc * (cardW + subColGap);
        for (const step of slice) {
          placedBoxes.set(step.id, { x, y, w: cardW, h: cardH });
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x + cardW);
          maxY = Math.max(maxY, y + cardH);
          y += cardH + rowGap;
        }
      }
      cursorX += groupW + colGap;
    });

    actions.renderCustom((world) => {
      const wireLayer = svg("svg", { class: "wires build-wires", width: 1, height: 1 });

      for (const edge of seq.edges) {
        const fromBox = placedBoxes.get(edge.from);
        const toBox = placedBoxes.get(edge.to);
        if (!fromBox || !toBox) continue;
        const bothBuilt = built.has(edge.from) && built.has(edge.to);
        if (!bothBuilt && challengeMode) continue;
        const goingRight = toBox.x >= fromBox.x;
        const sx = goingRight ? fromBox.x + fromBox.w : fromBox.x;
        const sy = fromBox.y + fromBox.h / 2;
        const ex = goingRight ? toBox.x : toBox.x + toBox.w;
        const ey = toBox.y + toBox.h / 2;
        const dir = goingRight ? 1 : -1;
        const bend = Math.max(40, Math.abs(ex - sx) * 0.44);
        const d = `M${sx} ${sy} C${sx + dir * bend} ${sy}, ${ex - dir * bend} ${ey}, ${ex - dir * 8} ${ey}`;
        const isLatest = bothBuilt && (edge.to === latestId || edge.from === latestId);
        const cls = bothBuilt
          ? isLatest
            ? "build-edge active"
            : "build-edge built"
          : "build-edge ghost";
        const g = svg("g", { class: cls });
        g.append(
          svg("path", { d, class: "bline" }),
          svg("path", { d: `M${ex} ${ey} l${-8 * dir} -4.5 v9Z`, class: "barrow" }),
        );
        wireLayer.append(g);
      }

      world.replaceChildren(wireLayer);

      // Layer column headers
      for (const hdr of colHeaders) {
        const hEl = el("div", `build-col-head${hdr.isFinal ? " final" : ""}`, hdr.label);
        hEl.style.left = `${hdr.x}px`;
        hEl.style.top = `${hdr.y}px`;
        hEl.style.width = `${hdr.w}px`;
        world.append(hEl);
      }

      // Cards (built + blueprint ghosts)
      for (const step of seq.steps) {
        const box = placedBoxes.get(step.id);
        if (!box) continue;
        const isBuilt = built.has(step.id);
        const isLatest = step.id === latestId;
        const isSelected = step.id === selectedId;
        const isWrong = step.id === wrongFlashId;
        const isReady = !isBuilt && step.prerequisites.every((p) => built.has(p));

        const card = el(
          "article",
          `build-node${isBuilt ? " built" : " ghost"}${isLatest ? " latest" : ""}${isSelected ? " selected" : ""}${isWrong ? " wrong" : ""}${challengeMode && !isBuilt ? " challenge-pick" : ""}`,
        );
        card.style.left = `${box.x}px`;
        card.style.top = `${box.y}px`;
        card.style.width = `${box.w}px`;
        card.style.height = `${box.h}px`;
        card.tabIndex = 0;

        const top = el("div", "build-node-top");
        const orderBadge = isBuilt
          ? `#${builtOrder.indexOf(step.id) + 1}`
          : challengeMode
            ? "?"
            : `#${step.step}`;
        top.append(
          el("span", "build-step-num", orderBadge),
          el("span", "build-role-pill", step.roleLabel),
        );
        if (isBuilt && step.drillKind) {
          top.append(el("span", "build-drill-hint", "Enter ↘"));
        } else if (!isBuilt && !challengeMode && isReady) {
          top.append(el("span", "build-ready-pill", "Ready"));
        }

        const title = el("div", "build-node-name", step.name);
        title.title = step.path;
        const desc = el(
          "p",
          "build-node-summary",
          isBuilt
            ? step.summary || step.whyNow
            : challengeMode
              ? "Click to try building this next"
              : `Needs ${step.prerequisites.length} ${step.prerequisites.length === 1 ? "prerequisite" : "prerequisites"}`,
        );

        card.append(top, title, desc);
        card.onclick = () => {
          if (challengeMode && !isBuilt) {
            handleChallengeGuess(step.id);
            return;
          }
          if (isBuilt) {
            selectedId = step.id;
            renderSidebar();
            drawCanvas(false);
          } else {
            // In Watch mode, clicking an unbuilt ready card builds it immediately!
            const res = evaluateChallengePick(seq, built, step.id);
            if (res.ok) {
              builtOrder.push(step.id);
              selectedId = step.id;
              renderAll(false);
            } else {
              lastFeedback = res;
              wrongFlashId = step.id;
              renderAll(false);
            }
          }
        };
        card.ondblclick = (e) => {
          e.stopPropagation();
          if (isBuilt) drillIntoStep(step);
        };
        world.append(card);
      }

      return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    }, refit);
  }

  function handleChallengeGuess(candidateId: string) {
    if (!sequence) return;
    challengeAttempts++;
    const result = evaluateChallengePick(sequence, builtSet(), candidateId);
    lastFeedback = result;
    if (result.ok) {
      wrongFlashId = undefined;
      if (!builtSet().has(candidateId)) {
        builtOrder.push(candidateId);
        challengeCorrect++;
        challengeStreak++;
      }
      selectedId = candidateId;
      renderAll(false);
      const box = placedBoxes.get(candidateId);
      if (box) actions.panToBox(box.x, box.y, box.w, box.h, 0.92);
    } else {
      challengeStreak = 0;
      wrongFlashId = candidateId;
      renderAll(false);
    }
  }

  function stepNext() {
    if (!sequence) return;
    const built = builtSet();
    const next = sequence.steps.find((s) => !built.has(s.id));
    if (!next) {
      stopPlay();
      renderSidebar();
      return;
    }
    builtOrder.push(next.id);
    selectedId = next.id;
    lastFeedback = undefined;
    wrongFlashId = undefined;
    renderAll(false);
    const box = placedBoxes.get(next.id);
    if (box) actions.panToBox(box.x, box.y, box.w, box.h, 0.92);
  }

  function stepPrev() {
    if (!builtOrder.length) return;
    stopPlay();
    builtOrder.pop();
    selectedId = builtOrder.at(-1);
    lastFeedback = undefined;
    wrongFlashId = undefined;
    renderAll(false);
  }

  function resetBuild() {
    stopPlay();
    builtOrder = [];
    selectedId = undefined;
    lastFeedback = undefined;
    wrongFlashId = undefined;
    challengeStreak = 0;
    challengeAttempts = 0;
    challengeCorrect = 0;
    renderAll(true);
  }

  function buildAll() {
    if (!sequence) return;
    stopPlay();
    builtOrder = sequence.steps.map((s) => s.id);
    selectedId = builtOrder.at(-1);
    lastFeedback = undefined;
    wrongFlashId = undefined;
    renderAll(true);
  }

  function drillIntoStep(step: BuildStep) {
    if (!currentModel) return;
    stopPlay();
    if (step.drillKind === "area" && step.drillId) {
      loadScope({ kind: "area", groupKey: step.drillId, label: step.name });
    } else if (step.drillKind === "file" && step.drillId) {
      const parentArea =
        scope.kind === "area" ? { groupKey: scope.groupKey, label: scope.label } : undefined;
      loadScope({
        kind: "file",
        fileId: step.drillId,
        label: step.name,
        ...(parentArea ? { parentArea } : {}),
      });
    } else if (step.drillKind === "function" && step.fileId && step.drillId) {
      actions.openFunctionFlowchart(step.fileId, step.drillId);
    }
  }

  function challengeCandidates(seq: BuildSequence): BuildStep[] {
    const built = builtSet();
    const unbuilt = seq.steps.filter((s) => !built.has(s.id));
    if (unbuilt.length <= 5) {
      return [...unbuilt].sort((a, b) => a.name.localeCompare(b.name));
    }
    const ready = unbuilt.filter((s) => s.prerequisites.every((p) => built.has(p)));
    const blocked = unbuilt.filter((s) => !s.prerequisites.every((p) => built.has(p)));
    const picks = [...ready.slice(0, 2), ...blocked.slice(0, 3)];
    return picks.sort((a, b) => a.name.localeCompare(b.name));
  }

  function renderSidebar() {
    if (activeTab !== "reconstruct") return;
    body.replaceChildren();
    if (!currentModel || !sequence) return;
    const seq = sequence;
    const total = seq.steps.length;
    const builtCount = builtOrder.length;
    const byId = new Map(seq.steps.map((s) => [s.id, s]));

    // 1. Hierarchical Scope Breadcrumbs + Feature Picker
    const scopeCard = el("div", "build-card");
    const crumbs = el("div", "build-crumbs");
    crumbs.append(
      button(
        "System",
        () => loadScope({ kind: "system" }),
        scope.kind === "system" ? "build-crumb active" : "build-crumb",
      ),
    );
    if (scope.kind === "blueprint") {
      crumbs.replaceChildren(
        button("Blueprint", () => setTab("blueprint"), "build-crumb"),
        el("span", "crumb-sep", "›"),
        el("span", "build-crumb active", scope.blueprint.title),
      );
    } else if (scope.kind === "area") {
      crumbs.append(el("span", "crumb-sep", "›"), el("span", "build-crumb active", scope.label));
    } else if (scope.kind === "feature") {
      crumbs.append(el("span", "crumb-sep", "›"), el("span", "build-crumb active", scope.title));
    } else if (scope.kind === "file") {
      if (scope.parentArea) {
        const pa = scope.parentArea;
        crumbs.append(
          el("span", "crumb-sep", "›"),
          button(pa.label, () => loadScope({ kind: "area", ...pa }), "build-crumb"),
        );
      }
      crumbs.append(el("span", "crumb-sep", "›"), el("span", "build-crumb active", scope.label));
    }
    scopeCard.append(crumbs);

    if (features.length) {
      const featSelect = el("select", "build-select");
      featSelect.setAttribute("aria-label", "Reconstruct a specific feature");
      featSelect.append(new Option("Or reconstruct a platform feature…", ""));
      for (const f of features.slice(0, 25)) {
        featSelect.append(
          new Option(
            `${f.title} (${f.upstreamCount + 1} files)`,
            f.moduleId,
            false,
            scope.kind === "feature" && scope.moduleId === f.moduleId,
          ),
        );
      }
      featSelect.onchange = () => {
        const hit = features.find((f) => f.moduleId === featSelect.value);
        if (hit) loadScope({ kind: "feature", moduleId: hit.moduleId, title: hit.title });
      };
      scopeCard.append(featSelect);
    }
    body.append(scopeCard);

    // 2. Watch vs Challenge Mode Switcher + Progress
    const ctrlCard = el("div", "build-card");
    const modeRow = el("div", "build-mode-row");
    modeRow.append(
      button(
        "Watch & Step",
        () => {
          challengeMode = false;
          lastFeedback = undefined;
          wrongFlashId = undefined;
          renderAll(false);
        },
        `build-mode-btn${!challengeMode ? " active" : ""}`,
      ),
      button(
        "Challenge me",
        () => {
          stopPlay();
          challengeMode = true;
          lastFeedback = undefined;
          wrongFlashId = undefined;
          if (builtOrder.length === total) builtOrder = [];
          renderAll(false);
        },
        `build-mode-btn${challengeMode ? " active" : ""}`,
      ),
    );

    const progHead = el("div", "build-prog-head");
    progHead.append(
      el("strong", "", `Built ${builtCount} / ${total}`),
      el(
        "span",
        "build-prog-meta",
        challengeMode && challengeAttempts > 0
          ? `Score ${challengeCorrect}/${challengeAttempts} · Streak ${challengeStreak}`
          : `${Math.round((builtCount / Math.max(1, total)) * 100)}%`,
      ),
    );
    const track = el("div", "build-prog-track");
    const fill = el("div", "build-prog-fill");
    fill.style.width = `${Math.round((builtCount / Math.max(1, total)) * 100)}%`;
    track.append(fill);
    ctrlCard.append(modeRow, progHead, track);

    if (!challengeMode) {
      const btnRow = el("div", "build-controls");
      const resetBtn = button("Reset", resetBuild, "build-ctrl-btn");
      const prevBtn = button("Prev", stepPrev, "build-ctrl-btn", "back");
      prevBtn.disabled = builtCount === 0;
      const playBtn = button(
        playing ? "Pause" : "Play",
        () => {
          if (playing) {
            stopPlay();
            renderSidebar();
            return;
          }
          if (builtOrder.length >= total) builtOrder = [];
          playing = true;
          stepNext();
          playTimer = window.setInterval(() => {
            if (!sequence || builtOrder.length >= sequence.steps.length) {
              stopPlay();
              renderSidebar();
              return;
            }
            stepNext();
          }, 1600);
          renderSidebar();
        },
        `build-ctrl-btn${playing ? " primary" : ""}`,
        playing ? "pause" : "play",
      );
      const nextBtn = button("Next", stepNext, "build-ctrl-btn primary", "arrow");
      nextBtn.disabled = builtCount >= total;
      const allBtn = button("All", buildAll, "build-ctrl-btn");
      allBtn.disabled = builtCount >= total;
      btnRow.append(resetBtn, prevBtn, playBtn, nextBtn, allBtn);
      ctrlCard.append(btnRow);
    } else {
      const resetRow = el("div", "build-controls");
      resetRow.append(
        button("Start over (0)", resetBuild, "build-ctrl-btn"),
        button(
          "Hint: unlock next",
          () => {
            stepNext();
          },
          "build-ctrl-btn",
        ),
      );
      ctrlCard.append(resetRow);
    }
    body.append(ctrlCard);

    // 3. Feedback Banner (Challenge or Watch premature click)
    if (lastFeedback) {
      const fb = el(
        "div",
        `build-feedback ${lastFeedback.ok ? "ok" : "warn"}`,
        lastFeedback.message,
      );
      body.append(fb);
    }

    // 4. Challenge Mode Candidate Picker
    if (challengeMode && builtCount < total) {
      const chCard = el("div", "build-card challenge");
      chCard.append(
        el("div", "build-sec-head", "Your turn — what should be built next?"),
        el(
          "p",
          "build-hint",
          "Pick an unbuilt piece below (or click a dashed blueprint card on the canvas) whose prerequisites already exist.",
        ),
      );
      const grid = el("div", "build-choices");
      for (const cand of challengeCandidates(seq)) {
        const b = button(cand.name, () => handleChallengeGuess(cand.id), "build-choice-btn");
        b.append(el("small", "", cand.roleLabel));
        grid.append(b);
      }
      chCard.append(grid);
      body.append(chCard);
    } else if (challengeMode && builtCount === total && total > 0) {
      const done = el("div", "build-feedback ok");
      done.textContent = `Complete! You reconstructed all ${total} pieces (${challengeCorrect}/${Math.max(1, challengeAttempts)} accurate picks). Click any built card to drill deeper!`;
      body.append(done);
    }

    // 5. Active Step Engineering Rationale & Drill-Down Card
    const focusId = selectedId ?? builtOrder.at(-1);
    const activeStep = focusId ? byId.get(focusId) : undefined;
    if (activeStep) {
      const infoCard = el("div", "build-card active-step");
      const top = el("div", "build-step-head");
      top.append(
        el("span", "guide-step-pill", `Built #${builtOrder.indexOf(activeStep.id) + 1}`),
        el("span", "guide-chapter-pill", `Layer ${activeStep.layer + 1}`),
        el("span", "guide-chapter-pill", activeStep.roleLabel),
      );
      infoCard.append(
        top,
        el("h3", "build-card-title", activeStep.name),
        el("p", "build-why", activeStep.whyNow),
      );

      if (activeStep.summary && activeStep.summary !== activeStep.whyNow) {
        infoCard.append(el("p", "build-sub", activeStep.summary));
      }

      if (activeStep.prerequisites.length) {
        const pWrap = el("div", "build-rel-group");
        pWrap.append(el("span", "build-rel-lbl", "Built on:"));
        for (const pid of activeStep.prerequisites.slice(0, 5)) {
          pWrap.append(el("span", "build-rel-chip", byId.get(pid)?.name ?? basename(pid)));
        }
        infoCard.append(pWrap);
      }
      if (activeStep.unlocks.length) {
        const uWrap = el("div", "build-rel-group");
        uWrap.append(el("span", "build-rel-lbl", "Unlocks:"));
        for (const uid of activeStep.unlocks.slice(0, 5)) {
          uWrap.append(el("span", "build-rel-chip unlock", byId.get(uid)?.name ?? basename(uid)));
        }
        infoCard.append(uWrap);
      }

      const actRow = el("div", "guide-actions");
      if (activeStep.drillKind === "area") {
        actRow.append(
          button(
            `Build files inside ${activeStep.name} →`,
            () => drillIntoStep(activeStep),
            "guide-action-btn primary",
          ),
        );
      } else if (activeStep.drillKind === "file") {
        actRow.append(
          button(
            `Build functions inside ${activeStep.name} →`,
            () => drillIntoStep(activeStep),
            "guide-action-btn primary",
          ),
        );
        if (activeStep.fileId) {
          const fid = activeStep.fileId;
          actRow.append(button("View code", () => actions.inspectCode(fid), "guide-action-btn"));
        }
      } else if (activeStep.drillKind === "function") {
        actRow.append(
          button(
            "Open Plain-English Flowchart ↘",
            () => drillIntoStep(activeStep),
            "guide-action-btn primary",
          ),
        );
        if (activeStep.fileId) {
          const fid = activeStep.fileId;
          actRow.append(button("View code", () => actions.inspectCode(fid), "guide-action-btn"));
        }
      }
      if (actRow.childElementCount) infoCard.append(actRow);
      body.append(infoCard);
    } else if (!challengeMode) {
      body.append(
        el(
          "div",
          "build-card",
          "Canvas starts empty at Step 0. Click Next or Play to watch the architecture build itself layer by layer from zero — or switch to Challenge me to test your engineering intuition.",
        ),
      );
    }
  }

  function renderAll(refit: boolean) {
    renderSidebar();
    drawCanvas(refit);
  }

  function loadScope(nextScope: BuildScope) {
    if (!currentModel) return;
    stopPlay();
    req?.abort();
    scope = nextScope;
    builtOrder = [];
    selectedId = undefined;
    lastFeedback = undefined;
    wrongFlashId = undefined;
    challengeStreak = 0;
    challengeAttempts = 0;
    challengeCorrect = 0;

    if (nextScope.kind === "blueprint") {
      sequence = blueprintToBuildSequence(nextScope.blueprint);
      if (!challengeMode && sequence.steps[0]) {
        builtOrder = [sequence.steps[0].id];
        selectedId = sequence.steps[0].id;
      }
      renderAll(true);
      return;
    }

    if (nextScope.kind === "system") {
      sequence = buildSystemOrder(currentModel.index, currentModel.intent);
      if (!sequence.steps.length) {
        body.replaceChildren(
          el(
            "div",
            "build-card",
            "No indexed source files in this folder yet. Switch to the Blueprint tab to design your architecture from scratch.",
          ),
          button("Open Blueprint Studio →", () => setTab("blueprint"), "guide-action-btn primary"),
        );
        return;
      }
      // Start at Step 1 in Watch mode so the first foundation is immediately clear (or Step 0 in Challenge mode!).
      if (!challengeMode && sequence.steps[0]) {
        builtOrder = [sequence.steps[0].id];
        selectedId = sequence.steps[0].id;
      }
      renderAll(true);
      return;
    }

    if (nextScope.kind === "area") {
      sequence = buildAreaFileOrder(currentModel.index, currentModel.intent, nextScope.groupKey);
      if (!challengeMode && sequence.steps[0]) {
        builtOrder = [sequence.steps[0].id];
        selectedId = sequence.steps[0].id;
      }
      renderAll(true);
      return;
    }

    if (nextScope.kind === "feature") {
      sequence = buildFeatureBuildOrder(
        currentModel.index,
        currentModel.intent,
        nextScope.moduleId,
        nextScope.title,
      );
      if (!challengeMode && sequence.steps[0]) {
        builtOrder = [sequence.steps[0].id];
        selectedId = sequence.steps[0].id;
      }
      renderAll(true);
      return;
    }

    // Level 3: File function build order (async fetch fileLogic)
    const file = currentModel.files.get(nextScope.fileId);
    if (!file) return;
    const controller = new AbortController();
    req = controller;
    body.replaceChildren(
      el("div", "build-card", `Loading functions inside ${basename(file.path)}…`),
    );
    void fileLogic(currentModel, file.id, controller.signal)
      .then((data: FileLogicData) => {
        if (controller.signal.aborted || !openState) return;
        sequence = buildFunctionOrder(file.path, file.id, data);
        if (!sequence.steps.length) {
          body.replaceChildren(
            el(
              "div",
              "build-card",
              `${basename(file.path)} defines types or exports with no internal function bodies to sequence.`,
            ),
            button(
              "← Back",
              () =>
                loadScope(
                  nextScope.parentArea
                    ? { kind: "area", ...nextScope.parentArea }
                    : { kind: "system" },
                ),
              "guide-action-btn",
            ),
          );
          return;
        }
        if (!challengeMode && sequence.steps[0]) {
          builtOrder = [sequence.steps[0].id];
          selectedId = sequence.steps[0].id;
        }
        renderAll(true);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        body.replaceChildren(
          el(
            "div",
            "build-card",
            error instanceof Error ? error.message : "Could not load file logic.",
          ),
        );
      });
  }

  function open(model: Graph, initialTab?: "reconstruct" | "blueprint") {
    currentModel = model;
    openState = true;
    panel.hidden = false;
    toggle.setAttribute("aria-pressed", "true");
    features = discoverPlatformFeatures(model.index, model.intent);
    const desiredTab: "reconstruct" | "blueprint" =
      initialTab ?? (model.index.modules.length === 0 ? "blueprint" : "reconstruct");
    activeTab = desiredTab;
    reconstructTabBtn.setAttribute("aria-pressed", String(desiredTab === "reconstruct"));
    blueprintTabBtn.setAttribute("aria-pressed", String(desiredTab === "blueprint"));
    if (desiredTab === "blueprint") {
      studio.activate(model);
    } else {
      studio.deactivate();
      loadScope({ kind: "system" });
    }
    window.requestAnimationFrame(() => {
      if (openState) actions.fit();
    });
  }

  function close(notify = false) {
    if (!openState) return;
    stopPlay();
    req?.abort();
    studio.deactivate();
    openState = false;
    panel.hidden = true;
    toggle.setAttribute("aria-pressed", "false");
    if (notify) actions.onExit();
  }

  get("exit-build").onclick = () => close(true);

  return {
    open,
    close,
    active: () => openState,
    activeTab: () => activeTab,
    pollBlueprint(model: Graph) {
      if (openState && activeTab === "blueprint") studio.poll(model);
    },
  };
}
