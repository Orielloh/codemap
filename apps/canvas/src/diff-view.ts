import type { ArchitectureDiff, DiffStatus } from "@codemap/air";
import { architectureDiffQuery, diffRefsQuery, type GitDiffRefs } from "./data.js";
import type { DiffOverlay } from "./diagram.js";
import { button, category, el, get, icon, skeletonRows } from "./dom.js";
import { basename, type FlowDirection, type Graph } from "./graph.js";

export interface DiffPanelActions {
  onOverlay: (overlay: DiffOverlay | undefined) => void;
  focusModule: (moduleId: string, groupKey: string) => void;
  openFeature: (moduleId: string, title: string) => void;
  currentFlow: () => FlowDirection;
}

export function buildDiffOverlay(
  model: Graph,
  diff: ArchitectureDiff,
  flow: FlowDirection,
  focusedKey?: string,
): DiffOverlay {
  const addedModules = new Set<string>();
  const modifiedModules = new Set<string>();
  const addedGroups = new Set<string>();
  const modifiedGroups = new Set<string>();
  const groupAddedCount = new Map<string, number>();
  const groupModCount = new Map<string, number>();

  for (const mod of diff.modules) {
    if (mod.status === "added") {
      addedModules.add(mod.id);
      groupAddedCount.set(mod.group, (groupAddedCount.get(mod.group) ?? 0) + 1);
    } else if (mod.status === "modified") {
      modifiedModules.add(mod.id);
      groupModCount.set(mod.group, (groupModCount.get(mod.group) ?? 0) + 1);
    } else if (mod.status === "removed") {
      groupModCount.set(mod.group, (groupModCount.get(mod.group) ?? 0) + 1);
    }
  }

  for (const [gKey, grp] of model.groups) {
    const addN = groupAddedCount.get(gKey) ?? 0;
    const modN = groupModCount.get(gKey) ?? 0;
    if (addN > 0 && addN === grp.files.length) addedGroups.add(gKey);
    else if (addN > 0 || modN > 0) modifiedGroups.add(gKey);
  }

  const addedEdges = new Set<string>();
  const crossFolderAddedEdges = new Set<string>();
  for (const edge of diff.edges) {
    if (edge.status !== "added") continue;
    const fromId = flow === "provides" ? edge.from : edge.to;
    const toId = flow === "provides" ? edge.to : edge.from;
    const filePair = `${fromId}\0${toId}`;
    addedEdges.add(filePair);
    if (edge.crossFolder) crossFolderAddedEdges.add(filePair);

    const gFrom = model.owners.get(fromId)?.key;
    const gTo = model.owners.get(toId)?.key;
    if (gFrom && gTo && gFrom !== gTo) {
      const grpPair = `${gFrom}\0${gTo}`;
      addedEdges.add(grpPair);
      if (edge.crossFolder) crossFolderAddedEdges.add(grpPair);
    }
  }

  return {
    addedModules,
    modifiedModules,
    addedGroups,
    modifiedGroups,
    addedEdges,
    crossFolderAddedEdges,
    ...(focusedKey !== undefined ? { focusedKey } : {}),
  };
}

export function diffPanel(actions: DiffPanelActions) {
  const panel = get("diff-panel");
  const toggle = get("changes");
  const baseSelect = get("diff-base");
  const summaryEl = get("diff-summary");
  const bodyEl = get("diff-body");

  let isOpen = false;
  let model: Graph | undefined;
  let savedRevision = "";
  let savedScrollTop = 0;
  let refsData: GitDiffRefs | undefined;
  let currentDiff: ArchitectureDiff | undefined;
  let statusFilter: "all" | DiffStatus = "all";
  let focusedId: string | undefined;
  let req: AbortController | undefined;

  function emitOverlay() {
    if (!isOpen || !model || !currentDiff) {
      actions.onOverlay(undefined);
      return;
    }
    actions.onOverlay(buildDiffOverlay(model, currentDiff, actions.currentFlow(), focusedId));
  }

  function renderDiff(diff: ArchitectureDiff) {
    summaryEl.replaceChildren();
    const { counts } = diff;
    const kpis = el("div", "diff-kpis");
    kpis.append(
      el("span", "diff-kpi added", `+${counts.modulesAdded} added`),
      el("span", "diff-kpi modified", `~${counts.modulesModified} modified`),
      el("span", "diff-kpi removed", `-${counts.modulesRemoved} removed`),
      el("span", "diff-kpi impacted", `${counts.impactedFeatures} features`),
    );
    summaryEl.append(kpis, el("p", "diff-headline", diff.summary));
    if (counts.newBoundaryViolations > 0) {
      const viol = el(
        "div",
        "diff-violation-alert",
        `${counts.newBoundaryViolations} new boundary ${counts.newBoundaryViolations === 1 ? "violation" : "violations"} introduced`,
      );
      summaryEl.append(viol);
    }
    if (counts.newCrossFolderEdges > 0) {
      const warn = el(
        "div",
        "diff-crossing-alert",
        `${counts.newCrossFolderEdges} new cross-folder ${counts.newCrossFolderEdges === 1 ? "connection" : "connections"} introduced`,
      );
      summaryEl.append(warn);
    }

    bodyEl.replaceChildren();

    // 0. Newly introduced boundary rule violations
    if (diff.newBoundaryViolations.length) {
      bodyEl.append(
        el(
          "h3",
          "diff-section-head",
          `New boundary violations (${diff.newBoundaryViolations.length})`,
        ),
      );
      for (const v of diff.newBoundaryViolations.slice(0, 12)) {
        const card = el("div", "diff-violation-card");
        card.append(
          el("div", "diff-violation-route", `${v.fromPath} → ${v.toPath}`),
          el("div", "diff-violation-rule", `${v.rule.level.toUpperCase()}: ${v.rule.reason}`),
        );
        bodyEl.append(card);
      }
    }

    // 1. Impacted Platform Features
    if (diff.impactedFeatures.length) {
      bodyEl.append(
        el("h3", "diff-section-head", `Impacted features (${diff.impactedFeatures.length})`),
      );
      for (const feat of diff.impactedFeatures.slice(0, 12)) {
        const card = el("div", "diff-feature-card");
        const head = el("div", "diff-feature-head");
        head.append(
          el("span", "diff-feature-title", feat.title),
          el(
            "span",
            `diff-chip ${feat.changedDirect ? "modified" : "impacted"}`,
            feat.changedDirect ? "Direct" : `${feat.changedUpstreamCount} upstream`,
          ),
        );
        const sub = el("p", "diff-feature-sub", feat.summary);
        const go = button(
          "Inspect evolution →",
          () => actions.openFeature(feat.moduleId, feat.title),
          "diff-evo-btn",
          "compass",
        );
        card.append(head, sub, go);
        bodyEl.append(card);
      }
    }

    // 2. Changed Files
    const filesHead = el("div", "diff-files-head");
    filesHead.append(el("h3", "diff-section-head", `Changed files (${diff.modules.length})`));
    const filterBar = el("div", "diff-filter-pills");
    for (const kind of ["all", "added", "modified", "removed"] as const) {
      const btn = button(
        kind === "all" ? "All" : kind[0]?.toUpperCase() + kind.slice(1),
        () => {
          statusFilter = kind;
          if (currentDiff) renderDiff(currentDiff);
        },
        `diff-filter-btn${statusFilter === kind ? " active" : ""}`,
      );
      filterBar.append(btn);
    }
    filesHead.append(filterBar);
    bodyEl.append(filesHead);

    const visibleModules =
      statusFilter === "all" ? diff.modules : diff.modules.filter((m) => m.status === statusFilter);
    if (!visibleModules.length) {
      bodyEl.append(el("p", "diff-empty", "No files match this filter."));
    }
    for (const mod of visibleModules.slice(0, 60)) {
      const btn = el("button", `diff-file-row status-${mod.status}`);
      btn.type = "button";
      btn.classList.toggle("selected", focusedId === mod.id);
      const top = el("div", "diff-file-top");
      top.append(
        el(
          "span",
          `diff-status-dot ${mod.status}`,
          mod.status === "added" ? "+" : mod.status === "removed" ? "−" : "~",
        ),
        el("span", "diff-file-name", basename(mod.path)),
        el("span", `feature-item-pkg ${category(basename(mod.group))}`, basename(mod.group)),
      );
      const sub = el("div", "diff-file-meta", `${mod.folder}/ · ${mod.summary}`);
      btn.append(top, sub);
      btn.disabled = mod.status === "removed";
      btn.onclick = () => {
        if (mod.status === "removed") return;
        focusedId = mod.id;
        emitOverlay();
        actions.focusModule(mod.id, mod.group);
        for (const item of bodyEl.querySelectorAll(".diff-file-row")) {
          item.classList.toggle("selected", item === btn);
        }
      };
      bodyEl.append(btn);
    }

    // 3. Added / Removed Connections
    if (diff.edges.length) {
      bodyEl.append(el("h3", "diff-section-head", `Connection changes (${diff.edges.length})`));
      for (const edge of diff.edges.slice(0, 30)) {
        const row = el(
          "div",
          `diff-edge-row status-${edge.status}${edge.crossFolder ? " cross" : ""}`,
        );
        row.append(
          el("span", `diff-status-dot ${edge.status}`, edge.status === "added" ? "+" : "−"),
          el("span", "diff-edge-from", basename(edge.fromPath)),
          icon("arrow"),
          el("span", "diff-edge-to", basename(edge.toPath)),
        );
        if (edge.crossFolder) {
          row.append(el("span", "diff-cross-tag", "cross-folder"));
        }
        row.title = `${edge.fromPath} → ${edge.toPath} (${edge.kind})`;
        bodyEl.append(row);
      }
    }
  }

  async function loadDiff(baseRef?: string) {
    if (!model) return;
    req?.abort();
    const controller = new AbortController();
    req = controller;
    summaryEl.textContent = "Computing architectural diff…";
    bodyEl.replaceChildren(skeletonRows(5));
    try {
      const diff = await architectureDiffQuery(model, baseRef, controller.signal);
      if (controller.signal.aborted || !isOpen) return;
      currentDiff = diff;
      focusedId = undefined;
      renderDiff(diff);
      emitOverlay();
    } catch (error) {
      if (controller.signal.aborted) return;
      summaryEl.textContent =
        error instanceof Error ? error.message : "Could not compute architectural diff.";
      bodyEl.replaceChildren();
      actions.onOverlay(undefined);
    }
  }

  async function open(nextModel: Graph) {
    const sameRev = savedRevision === nextModel.index.revision;
    model = nextModel;
    savedRevision = nextModel.index.revision;
    isOpen = true;
    panel.hidden = false;
    toggle.setAttribute("aria-pressed", "true");

    // Instant IDE-style restore when returning to Changes on the same revision.
    if (sameRev && currentDiff && refsData) {
      renderDiff(currentDiff);
      bodyEl.scrollTop = savedScrollTop;
      emitOverlay();
      return;
    }

    statusFilter = "all";
    focusedId = undefined;
    currentDiff = undefined;
    savedScrollTop = 0;
    summaryEl.textContent = "Reading local git history…";
    bodyEl.replaceChildren(skeletonRows(5));

    req?.abort();
    const controller = new AbortController();
    req = controller;
    try {
      const refs = await diffRefsQuery(nextModel, controller.signal);
      if (controller.signal.aborted || !isOpen) return;
      refsData = refs;
      if (baseSelect instanceof HTMLSelectElement) {
        baseSelect.replaceChildren();
        for (const item of refs.refs) {
          const opt = document.createElement("option");
          opt.value = item.ref;
          opt.title = item.label;
          opt.textContent = item.label.length > 44 ? `${item.label.slice(0, 43)}…` : item.label;
          baseSelect.append(opt);
        }
        baseSelect.disabled = !refs.available;
      }
      if (!refs.available || !refs.defaultBase) {
        summaryEl.textContent = "No git commit history available in this folder.";
        bodyEl.replaceChildren();
        actions.onOverlay(undefined);
        return;
      }
      await loadDiff(refs.defaultBase);
    } catch (error) {
      if (controller.signal.aborted) return;
      summaryEl.textContent = error instanceof Error ? error.message : "Git history unavailable.";
      bodyEl.replaceChildren();
      actions.onOverlay(undefined);
    }
  }

  function close() {
    if (!isOpen) return;
    req?.abort();
    savedScrollTop = bodyEl.scrollTop;
    isOpen = false;
    panel.hidden = true;
    toggle.setAttribute("aria-pressed", "false");
    actions.onOverlay(undefined);
  }

  if (baseSelect instanceof HTMLSelectElement) {
    baseSelect.onchange = () => {
      if (baseSelect.value) void loadDiff(baseSelect.value);
    };
  }
  get("exit-diff").onclick = close;

  return {
    open,
    close,
    active: () => isOpen,
    currentDiff: () => currentDiff,
    refreshOverlay: emitOverlay,
    hasRefs: () => !!refsData?.available,
  };
}
