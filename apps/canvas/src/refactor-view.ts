import {
  directoryOf,
  discoverPlatformFeatures,
  formatRefactorBrief,
  type MoveProposal,
  normalizeTargetFolder,
  type PlatformFeature,
  type RefactorPlan,
  recommendMoveTargets,
  simulateFolderRefactor,
} from "@codemap/air";
import { button, downloadJson, el, get, icon } from "./dom.js";
import { basename, type Graph } from "./graph.js";

export interface RefactorPanelActions {
  onSpotlight: (keys: ReadonlySet<string> | undefined) => void;
  openFeature: (moduleId: string, title: string) => void;
  inspectFile: (fileId: string) => void;
}

export function refactorPanel(actions: RefactorPanelActions) {
  const panel = get("refactor-panel");
  const body = get("refactor-body");

  let openState = false;
  let currentModel: Graph | undefined;
  let cachedFeatures: readonly PlatformFeature[] = [];
  let activeModuleId: string | undefined;
  let staged: MoveProposal[] = [];
  let customFolderError = "";
  let copiedTimer: number | undefined;

  function stageMove(moduleId: string, rawTarget: string) {
    if (!currentModel) return;
    customFolderError = "";
    try {
      const targetFolder = normalizeTargetFolder(rawTarget);
      const mod = currentModel.files.get(moduleId);
      if (!mod) return;
      staged = staged.filter((m) => m.moduleId !== moduleId);
      if (targetFolder !== directoryOf(mod.path)) {
        staged.push({ moduleId, targetFolder });
      }
      render();
    } catch (error) {
      customFolderError = error instanceof Error ? error.message : "Invalid folder path.";
      render();
    }
  }

  function removeMove(moduleId: string) {
    staged = staged.filter((m) => m.moduleId !== moduleId);
    render();
  }

  function syncSpotlight(plan?: RefactorPlan) {
    if (!openState || !currentModel) {
      actions.onSpotlight(undefined);
      return;
    }
    const keys = new Set<string>();
    const addModule = (id: string) => {
      keys.add(id);
      const grp = currentModel?.owners.get(id)?.key;
      if (grp) keys.add(grp);
    };
    if (activeModuleId) addModule(activeModuleId);
    if (plan) {
      for (const mv of plan.moves) {
        addModule(mv.moduleId);
        // Also spotlight any group that owns files inside the destination folder.
        const destFolder = currentModel.folders.folders[mv.toFolder];
        for (const memberId of destFolder?.modules ?? []) {
          const grp = currentModel.owners.get(memberId)?.key;
          if (grp) keys.add(grp);
        }
      }
      for (const rw of plan.rewrites) {
        addModule(rw.fileId);
      }
    }
    actions.onSpotlight(keys.size ? keys : undefined);
  }

  function render() {
    body.replaceChildren();
    if (!openState || !currentModel) return;
    const model = currentModel;

    // Default active module: first misplaced file, or first staged file, or first file.
    if (!activeModuleId || !model.files.has(activeModuleId)) {
      activeModuleId =
        staged[0]?.moduleId ?? model.folders.misplaced[0]?.moduleId ?? model.index.modules[0]?.id;
    }
    const activeMod = activeModuleId ? model.files.get(activeModuleId) : undefined;
    const plan = staged.length
      ? simulateFolderRefactor(model.index, staged, model.intent, model.folders, cachedFeatures)
      : undefined;
    syncSpotlight(plan);

    // 1. Misplaced quick-select bar (if repo has flagged Move? modules)
    if (model.folders.misplaced.length) {
      const flaggedSec = el("div", "refactor-section");
      flaggedSec.append(
        el(
          "div",
          "refactor-sec-head",
          `Flagged for folder review (${model.folders.misplaced.length})`,
        ),
      );
      const chips = el("div", "refactor-chips");
      for (const item of model.folders.misplaced.slice(0, 6)) {
        const isCurrent = item.moduleId === activeModuleId;
        const isStaged = staged.some((s) => s.moduleId === item.moduleId);
        const btn = button(
          `${basename(item.path)} → ${basename(item.suggestedFolder)}/`,
          () => {
            activeModuleId = item.moduleId;
            stageMove(item.moduleId, item.suggestedFolder);
          },
          `refactor-chip${isCurrent ? " active" : ""}${isStaged ? " staged" : ""}`,
        );
        btn.title = item.reason;
        chips.append(btn);
      }
      flaggedSec.append(chips);
      body.append(flaggedSec);
    }

    // 2. Move Builder for active file
    const builder = el("div", "refactor-card");
    const filePickerRow = el("div", "refactor-picker-row");
    const fileLabel = el("label", "refactor-label", "File to move");
    fileLabel.htmlFor = "refactor-file-select";
    const fileSelect = el("select", "refactor-select");
    fileSelect.id = "refactor-file-select";
    const sortedFiles = [...model.index.modules].sort((a, b) => a.path.localeCompare(b.path));
    for (const mod of sortedFiles) {
      const opt = new Option(mod.path, mod.id, false, mod.id === activeModuleId);
      fileSelect.append(opt);
    }
    fileSelect.onchange = () => {
      activeModuleId = fileSelect.value;
      customFolderError = "";
      render();
    };
    filePickerRow.append(fileLabel, fileSelect);
    builder.append(filePickerRow);

    if (activeMod) {
      const curDir = directoryOf(activeMod.path);
      const stagedForActive = staged.find((s) => s.moduleId === activeMod.id);
      const recs = recommendMoveTargets(model.index, activeMod.id, model.intent, model.folders, 4);

      if (recs.length) {
        builder.append(el("div", "refactor-subhead", "Recommended target folders"));
        const recList = el("div", "refactor-rec-list");
        for (const rec of recs) {
          const picked = stagedForActive?.targetFolder === rec.targetFolder;
          const row = el("button", `refactor-rec${picked ? " selected" : ""}`);
          row.type = "button";
          const top = el("div", "refactor-rec-top");
          const deltaText =
            rec.crossFolderDelta < 0
              ? `${rec.crossFolderDelta} cross-folder`
              : rec.crossFolderDelta > 0
                ? `+${rec.crossFolderDelta} cross-folder`
                : "0 cross-folder";
          const deltaCls =
            rec.crossFolderDelta < 0
              ? "refactor-delta good"
              : rec.crossFolderDelta > 0
                ? "refactor-delta warn"
                : "refactor-delta neutral";
          top.append(
            el("span", "refactor-rec-folder", `${rec.targetFolder}/`),
            el("span", deltaCls, deltaText),
          );
          const sub = el(
            "div",
            "refactor-rec-reason",
            `${rec.reason} · ${rec.rewriteCount} ${rec.rewriteCount === 1 ? "rewrite" : "rewrites"}`,
          );
          row.append(top, sub);
          row.onclick = () => stageMove(activeMod.id, rec.targetFolder);
          recList.append(row);
        }
        builder.append(recList);
      }

      // Custom / Any existing or new folder input
      const destRow = el("div", "refactor-dest-row");
      const datalist = el("datalist");
      datalist.id = "refactor-folder-options";
      for (const f of model.folders.folderOrder) {
        if (f !== curDir) datalist.append(new Option(f));
      }
      const destInput = el("input", "refactor-dest-input");
      destInput.type = "text";
      destInput.setAttribute("list", "refactor-folder-options");
      destInput.placeholder = "Existing or new folder…";
      destInput.setAttribute("aria-label", "Destination folder path");
      destInput.value = stagedForActive?.targetFolder ?? "";
      const stageBtn = button(
        stagedForActive ? "Update" : "Stage",
        () => stageMove(activeMod.id, destInput.value),
        "refactor-stage-btn",
      );
      destInput.onkeydown = (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          stageMove(activeMod.id, destInput.value);
        }
      };
      destRow.append(destInput, stageBtn, datalist);
      builder.append(el("div", "refactor-subhead", "Or choose / create any folder"), destRow);
      if (customFolderError) {
        builder.append(el("div", "refactor-error", customFolderError));
      }
    }
    body.append(builder);

    // 3. Staged Move Queue + Live Impact Analysis
    if (!plan?.moves.length) {
      body.append(
        el(
          "p",
          "refactor-empty",
          "Pick a recommended folder or enter a destination path above to preview cohesion gains, exact import rewrites, and impacted features. Read-only — no files are modified on disk.",
        ),
      );
      return;
    }

    const queueCard = el("div", "refactor-card");
    const qHead = el("div", "refactor-queue-head");
    qHead.append(
      el("strong", "", `Move Queue (${plan.moves.length})`),
      button(
        "Reset",
        () => {
          staged = [];
          render();
        },
        "guide-clear",
      ),
    );
    queueCard.append(qHead);

    for (const mv of plan.moves) {
      const item = el("div", "refactor-move-row");
      const pathCol = el("div", "refactor-move-paths");
      pathCol.append(
        el("div", "refactor-move-from", mv.fromPath),
        el("div", "refactor-move-to", `→ ${mv.toPath}`),
      );
      const rm = button("", () => removeMove(mv.moduleId), "refactor-remove", "x");
      rm.title = `Remove ${basename(mv.fromPath)} from queue`;
      rm.setAttribute("aria-label", rm.title);
      item.append(pathCol, rm);
      queueCard.append(item);
    }

    // KPI Summary Strip
    const kpis = el("div", "refactor-kpis");
    const crossCls =
      plan.metrics.crossFolderDelta < 0
        ? "good"
        : plan.metrics.crossFolderDelta > 0
          ? "warn"
          : "neutral";
    const mkKpi = (label: string, val: string, tone = "neutral") => {
      const box = el("div", `refactor-kpi ${tone}`);
      box.append(el("span", "refactor-kpi-val", val), el("span", "refactor-kpi-lbl", label));
      return box;
    };
    kpis.append(
      mkKpi(
        "Cross-folder",
        `${plan.metrics.crossFolderEdgesBefore} → ${plan.metrics.crossFolderEdgesAfter}`,
        crossCls,
      ),
      mkKpi("Import rewrites", String(plan.metrics.rewritesRequired)),
      mkKpi(
        "Misplaced",
        `${plan.metrics.misplacedBefore} → ${plan.metrics.misplacedAfter}`,
        plan.metrics.misplacedAfter < plan.metrics.misplacedBefore ? "good" : "neutral",
      ),
    );
    queueCard.append(kpis, el("p", "refactor-summary", plan.summary));

    if (plan.warnings.length) {
      const warnBox = el("div", "refactor-warnings");
      for (const w of plan.warnings) warnBox.append(el("div", "", `⚠ ${w}`));
      queueCard.append(warnBox);
    }

    // Export Buttons (Copy Agent Brief + Download JSON)
    const exportRow = el("div", "refactor-export-row");
    const copyBtn = button(
      "Copy Agent Brief",
      () => {
        const brief = formatRefactorBrief(plan);
        void navigator.clipboard?.writeText(brief).then(() => {
          const span = copyBtn.querySelector(".label");
          if (span) span.textContent = "Copied brief ✓";
          window.clearTimeout(copiedTimer);
          copiedTimer = window.setTimeout(() => {
            if (span) span.textContent = "Copy Agent Brief";
          }, 1800);
        });
      },
      "guide-action-btn primary",
      "code",
    );
    const dlBtn = button(
      "JSON",
      () => downloadJson(`${model.index.repository}-refactor-plan.json`, plan),
      "guide-action-btn",
      "save",
    );
    exportRow.append(copyBtn, dlBtn);
    queueCard.append(exportRow);
    body.append(queueCard);

    // 4. Folder Cohesion Deltas
    if (plan.folderDeltas.length) {
      const fSec = el("div", "refactor-section");
      fSec.append(el("div", "refactor-sec-head", "Folder cohesion impact"));
      for (const d of plan.folderDeltas) {
        const row = el("div", "refactor-folder-row");
        const name = el("div", "refactor-folder-name");
        name.append(icon("folder"), el("span", "", `${d.folder}/`));
        if (d.isNewFolder) name.append(el("span", "refactor-new-pill", "NEW"));
        const beforeStr = d.cohesionBefore === null ? "—" : `${d.cohesionBefore}%`;
        const afterStr = d.cohesionAfter === null ? "—" : `${d.cohesionAfter}%`;
        const gain = (d.cohesionAfter ?? 0) - (d.cohesionBefore ?? 0);
        const cls =
          d.cohesionAfter !== null && d.cohesionBefore !== null && gain > 0
            ? "refactor-delta good"
            : d.cohesionAfter !== null && d.cohesionBefore !== null && gain < 0
              ? "refactor-delta warn"
              : "refactor-delta neutral";
        const stats = el("div", "refactor-folder-stats");
        stats.append(
          el("span", "refactor-file-count", `${d.filesBefore}→${d.filesAfter}f`),
          el("span", cls, `${beforeStr} → ${afterStr}`),
        );
        row.append(name, stats);
        fSec.append(row);
      }
      body.append(fSec);
    }

    // 5. Exact Import Rewrites
    if (plan.rewrites.length) {
      const det = el("details", "refactor-details");
      det.open = plan.rewrites.length <= 8;
      const sum = el("summary", "refactor-details-sum");
      sum.append(icon("right"), el("span", "", `Import rewrites (${plan.rewrites.length})`));
      det.append(sum);
      const list = el("div", "refactor-rewrite-list");
      for (const rw of plan.rewrites.slice(0, 40)) {
        const item = el("button", "refactor-rewrite-row");
        item.type = "button";
        item.onclick = () => actions.inspectFile(rw.fileId);
        item.append(
          el("div", "refactor-rewrite-file", rw.fileNewPath),
          el("div", "refactor-rewrite-spec", `${rw.oldSpecifier}  →  ${rw.newSpecifier}`),
        );
        if (rw.requiresManualReview) {
          item.append(
            el("div", "refactor-rewrite-note", rw.note ?? "Verify package/alias import manually."),
          );
        }
        list.append(item);
      }
      if (plan.rewrites.length > 40) {
        list.append(
          el("div", "refactor-empty", `+ ${plan.rewrites.length - 40} more in Agent Brief / JSON.`),
        );
      }
      det.append(list);
      body.append(det);
    }

    // 6. Impacted Platform Features
    if (plan.impactedFeatures.length) {
      const featSec = el("div", "refactor-section");
      featSec.append(
        el("div", "refactor-sec-head", `Impacted features (${plan.impactedFeatures.length})`),
      );
      const chips = el("div", "refactor-chips");
      for (const f of plan.impactedFeatures) {
        chips.append(
          button(f.title, () => actions.openFeature(f.moduleId, f.title), "refactor-feat-chip"),
        );
      }
      featSec.append(chips);
      body.append(featSec);
    }
  }

  function open(
    model: Graph,
    initial?: { readonly moduleId: string; readonly targetFolder?: string },
  ) {
    currentModel = model;
    openState = true;
    panel.hidden = false;
    cachedFeatures = discoverPlatformFeatures(model.index, model.intent);
    customFolderError = "";
    if (initial) {
      activeModuleId = initial.moduleId;
      if (initial.targetFolder) {
        try {
          const norm = normalizeTargetFolder(initial.targetFolder);
          const mod = model.files.get(initial.moduleId);
          if (mod && norm !== directoryOf(mod.path)) {
            staged = [
              ...staged.filter((m) => m.moduleId !== initial.moduleId),
              { moduleId: initial.moduleId, targetFolder: norm },
            ];
          }
        } catch {
          // Ignore invalid prefill
        }
      }
    }
    render();
  }

  function close() {
    if (!openState) return;
    openState = false;
    panel.hidden = true;
    actions.onSpotlight(undefined);
  }

  function clear() {
    staged = [];
    activeModuleId = undefined;
    customFolderError = "";
  }

  get("exit-refactor").onclick = close;

  return {
    open,
    close,
    clear,
    active: () => openState,
  };
}
