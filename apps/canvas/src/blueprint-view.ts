import {
  type ArchitectureBlueprint,
  type BlueprintModule,
  type BlueprintReconciliation,
  type BlueprintRole,
  type BlueprintTemplateId,
  createStarterBlueprint,
  formatBlueprintAgentBrief,
  reconcileBlueprint,
  seedBlueprintFromIndex,
} from "@codemap/air";
import { blueprintQuery, saveBlueprint } from "./data.js";
import type { DeepBounds } from "./deep-views.js";
import { button, el, svg } from "./dom.js";
import { basename, type Graph } from "./graph.js";

export interface BlueprintStudioActions {
  body: HTMLElement;
  renderCustom: (fn: (world: HTMLElement) => DeepBounds, refit?: boolean) => void;
  fit: () => void;
  inspectCode: (fileId: string) => void;
  onStepBlueprint: (blueprint: ArchitectureBlueprint) => void;
}

const ROLES: readonly { readonly value: BlueprintRole; readonly label: string }[] = [
  { value: "foundation", label: "Foundation" },
  { value: "domain", label: "Domain Logic" },
  { value: "service", label: "Service" },
  { value: "infrastructure", label: "Infrastructure" },
  { value: "interface", label: "Interface / API" },
  { value: "entrypoint", label: "Entry Point" },
  { value: "test", label: "Verification" },
];

function slugifyId(path: string, existing: ReadonlySet<string>): string {
  const base = path
    .replace(/\.(?:[cm]?[jt]s|[jt]sx|py|go|rs)$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const root = base || "module";
  if (!existing.has(root)) return root;
  let n = 2;
  while (existing.has(`${root}-${n}`)) n++;
  return `${root}-${n}`;
}

export function blueprintStudio(actions: BlueprintStudioActions) {
  let active = false;
  let currentModel: Graph | undefined;
  let blueprint: ArchitectureBlueprint | null = null;
  let reconciliation: BlueprintReconciliation | null = null;
  let lastStamp = "";
  let selectedModId: string | undefined;
  let saveState = "";
  let errorMsg = "";
  let req: AbortController | undefined;

  async function persist(next: ArchitectureBlueprint, refit = false) {
    req?.abort();
    const controller = new AbortController();
    req = controller;
    saveState = "Saving…";
    errorMsg = "";
    // Optimistically reconcile locally so UI feels instant
    blueprint = next;
    reconciliation = currentModel ? reconcileBlueprint(next, currentModel.index) : null;
    renderAll(refit);
    try {
      const res = await saveBlueprint(next, controller.signal);
      if (controller.signal.aborted) return;
      blueprint = res.blueprint;
      reconciliation = res.reconciliation;
      lastStamp = res.stamp;
      saveState = "Saved to codemap.blueprint.json";
      renderAll(false);
    } catch (err) {
      if (controller.signal.aborted) return;
      errorMsg = err instanceof Error ? err.message : "Could not save blueprint.";
      saveState = "";
      renderSidebar();
    }
  }

  function startTemplate(template: BlueprintTemplateId) {
    const title = currentModel?.index.repository || "New Architecture";
    const starter = createStarterBlueprint(title, template);
    selectedModId = starter.modules[0]?.id;
    void persist(starter, true);
  }

  function seedFromCurrent() {
    if (!currentModel) return;
    const seeded = seedBlueprintFromIndex(currentModel.index, currentModel.intent);
    selectedModId = seeded.modules[0]?.id;
    void persist(seeded, true);
  }

  function drawCanvas(refit: boolean) {
    if (!active) return;
    if (!blueprint) {
      actions.renderCustom((world) => {
        world.replaceChildren();
        const empty = el("div", "bp-empty-canvas");
        empty.append(
          el("div", "bp-empty-title", "Greenfield Blueprint Canvas"),
          el(
            "p",
            "bp-empty-sub",
            "Pick a starter template in the left panel — or ask your AI agent to call codemap_blueprint_upsert — to design your architecture live from foundations to entry points.",
          ),
        );
        world.append(empty);
        return { x: 0, y: 0, w: 560, h: 240 };
      }, refit);
      return;
    }

    const bp = blueprint;
    const rec = reconciliation;
    const recById = new Map(rec?.modules.map((m) => [m.module.id, m]) ?? []);
    const linkStatusByKey = new Map(
      rec?.links.map((l) => [`${l.link.from}->${l.link.to}`, l.status]) ?? [],
    );

    const cardW = 252;
    const cardH = 112;
    const colGap = 94;
    const rowGap = 20;
    const headerY = -44;

    const layers = [...bp.layers];
    for (const m of bp.modules) {
      if (!layers.includes(m.layer)) layers.push(m.layer);
    }
    if (layers.length === 0) layers.push("core", "services", "app");

    const placed = new Map<string, { x: number; y: number; w: number; h: number }>();
    const headers: { x: number; y: number; w: number; label: string; isLast: boolean }[] = [];
    let cursorX = 0;
    let minX = 0;
    let minY = headerY;
    let maxX = cardW;
    let maxY = cardH + 60;

    layers.forEach((layerName, idx) => {
      const mods = bp.modules.filter((m) => m.layer === layerName);
      headers.push({
        x: cursorX,
        y: headerY,
        w: cardW,
        label:
          idx === 0
            ? `${layerName} · Foundation`
            : idx === layers.length - 1 && layers.length > 1
              ? `${layerName} · Surface`
              : layerName,
        isLast: idx === layers.length - 1 && layers.length > 1,
      });

      const colH = Math.max(1, mods.length) * cardH + Math.max(0, mods.length - 1) * rowGap;
      let y = Math.max(12, 240 - colH / 2);
      for (const mod of mods) {
        placed.set(mod.id, { x: cursorX, y, w: cardW, h: cardH });
        minX = Math.min(minX, cursorX);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, cursorX + cardW);
        maxY = Math.max(maxY, y + cardH);
        y += cardH + rowGap;
      }
      if (mods.length === 0) {
        maxX = Math.max(maxX, cursorX + cardW);
      }
      cursorX += cardW + colGap;
    });

    actions.renderCustom((world) => {
      const wireLayer = svg("svg", { class: "wires bp-wires", width: 1, height: 1 });

      for (const link of bp.links) {
        const fromBox = placed.get(link.from);
        const toBox = placed.get(link.to);
        if (!fromBox || !toBox) continue;
        const goingRight = toBox.x >= fromBox.x;
        const sx = goingRight ? fromBox.x + fromBox.w : fromBox.x;
        const sy = fromBox.y + fromBox.h / 2;
        const ex = goingRight ? toBox.x : toBox.x + toBox.w;
        const ey = toBox.y + toBox.h / 2;
        const dir = goingRight ? 1 : -1;
        const bend = Math.max(38, Math.abs(ex - sx) * 0.44);
        const d = `M${sx} ${sy} C${sx + dir * bend} ${sy}, ${ex - dir * bend} ${ey}, ${ex - dir * 8} ${ey}`;
        const status = linkStatusByKey.get(`${link.from}->${link.to}`) ?? "planned";
        const g = svg("g", { class: `bp-edge ${status}` });
        g.append(
          svg("path", { d, class: "bpline" }),
          svg("path", { d: `M${ex} ${ey} l${-8 * dir} -4.5 v9Z`, class: "bparrow" }),
        );
        wireLayer.append(g);
      }

      world.replaceChildren(wireLayer);

      for (const hdr of headers) {
        const hEl = el("div", `build-col-head${hdr.isLast ? " final" : ""}`, hdr.label);
        hEl.style.left = `${hdr.x}px`;
        hEl.style.top = `${hdr.y}px`;
        hEl.style.width = `${hdr.w}px`;
        world.append(hEl);
      }

      if (bp.modules.length === 0) {
        const hint = el(
          "div",
          "bp-empty-hint",
          "Use + Add Module on the left (or ask your AI agent via codemap_blueprint_upsert) to place your first planned module.",
        );
        hint.style.left = "0px";
        hint.style.top = "32px";
        hint.style.width = `${Math.max(520, cursorX - colGap)}px`;
        world.append(hint);
      }

      for (const mod of bp.modules) {
        const box = placed.get(mod.id);
        if (!box) continue;
        const modRec = recById.get(mod.id);
        const status = modRec?.status ?? "planned";
        const isNext = rec?.nextRecommendedId === mod.id;
        const isSelected = selectedModId === mod.id;

        const card = el(
          "article",
          `build-node bp-node ${status}${isNext ? " next-up" : ""}${isSelected ? " selected" : ""}`,
        );
        card.style.left = `${box.x}px`;
        card.style.top = `${box.y}px`;
        card.style.width = `${box.w}px`;
        card.style.height = `${box.h}px`;
        card.tabIndex = 0;

        const top = el("div", "build-node-top");
        const statusLabel =
          status === "implemented"
            ? "Implemented"
            : status === "partial"
              ? "Partial"
              : isNext
                ? "Next to build"
                : "Planned";
        top.append(
          el("span", `bp-status-pill ${status}${isNext ? " next" : ""}`, statusLabel),
          el("span", "build-role-pill", mod.role),
        );

        const title = el("div", "build-node-name", basename(mod.path));
        title.title = mod.path;
        const pathLine = el("div", "bp-node-path", mod.path);
        const summary = el("p", "build-node-summary", mod.intent);

        card.append(top, title, pathLine, summary);
        card.onclick = () => {
          selectedModId = mod.id;
          renderSidebar();
          drawCanvas(false);
        };
        card.ondblclick = () => {
          if (modRec?.matchedModuleId) actions.inspectCode(modRec.matchedModuleId);
        };
        world.append(card);
      }

      return { x: minX, y: minY, w: Math.max(400, maxX - minX), h: Math.max(220, maxY - minY) };
    }, refit);
  }

  function renderSidebar() {
    const body = actions.body;
    body.replaceChildren();

    if (errorMsg) {
      const errCard = el("div", "build-feedback warn", errorMsg);
      body.append(errCard);
    }

    if (!blueprint) {
      const card = el("div", "build-card active-step");
      card.append(
        el("span", "build-pill", "Greenfield Studio"),
        el("h3", "build-card-title", "Design before you code"),
        el(
          "p",
          "build-why",
          "Create a portable codemap.blueprint.json that you and your AI agent co-design live. As code is written, planned blocks automatically light up green and drift is flagged.",
        ),
      );
      const btns = el("div", "bp-template-stack");
      btns.append(
        button("Start blank blueprint", () => startTemplate("blank"), "guide-action-btn primary"),
        button("Full-Stack App template", () => startTemplate("fullstack"), "guide-action-btn"),
        button("CLI / Engine template", () => startTemplate("cli-engine"), "guide-action-btn"),
      );
      if (currentModel && currentModel.index.modules.length > 0) {
        btns.append(
          button(
            `Seed from ${currentModel.index.repository}`,
            () => seedFromCurrent(),
            "guide-action-btn",
          ),
        );
      }
      card.append(btns);
      body.append(card);
      return;
    }

    const bp = blueprint;
    const rec = reconciliation;

    // 1. Header & Live Reconciliation Progress Card
    const summaryCard = el("div", "build-card");
    const titleRow = el("div", "bp-title-row");
    titleRow.append(
      el("strong", "bp-title", bp.title),
      el("span", "bp-file-tag", "codemap.blueprint.json"),
    );
    summaryCard.append(titleRow);
    if (bp.description) summaryCard.append(el("p", "build-summary-line", bp.description));

    if (rec) {
      const progTop = el("div", "build-prog-head");
      progTop.append(
        el("strong", "", `Implemented ${rec.implementedCount} / ${rec.totalPlanned}`),
        el("span", "build-prog-meta", `${rec.completionPercent}%`),
      );
      const track = el("div", "build-prog-track");
      const fill = el("div", "build-prog-fill bp-fill");
      fill.style.width = `${rec.completionPercent}%`;
      track.append(fill);

      const metrics = el("div", "bp-metrics-row");
      metrics.append(
        el("span", "bp-metric planned", `${rec.plannedCount} planned`),
        el("span", "bp-metric partial", `${rec.partialCount} partial`),
        el("span", "bp-metric drift", `${rec.unplannedCount} drift`),
        ...(rec.violations.length > 0
          ? [
              el(
                "span",
                "bp-metric violation",
                `${rec.violations.length} violation${rec.violations.length === 1 ? "" : "s"}`,
              ),
            ]
          : []),
      );
      summaryCard.append(progTop, track, metrics);
    }

    if (saveState) summaryCard.append(el("div", "bp-save-note", saveState));

    const actionsRow = el("div", "bp-top-actions");
    const copyBtn = button(
      "Copy Agent Brief",
      () => {
        const brief = formatBlueprintAgentBrief(bp, rec ?? undefined);
        void navigator.clipboard?.writeText(brief).then(() => {
          copyBtn.textContent = "Copied brief ✓";
          window.setTimeout(() => {
            copyBtn.textContent = "Copy Agent Brief";
          }, 1800);
        });
      },
      "guide-action-btn primary",
    );
    actionsRow.append(copyBtn);
    if (bp.modules.length > 0) {
      actionsRow.append(
        button("Step build order →", () => actions.onStepBlueprint(bp), "guide-action-btn"),
      );
    }
    summaryCard.append(actionsRow);
    body.append(summaryCard);

    // 2. Selected Module Inspector / Editor
    const activeMod =
      bp.modules.find((m) => m.id === selectedModId) ??
      (rec?.nextRecommendedId
        ? bp.modules.find((m) => m.id === rec.nextRecommendedId)
        : undefined) ??
      bp.modules[0];

    if (activeMod) {
      selectedModId = activeMod.id;
      const modRec = rec?.modules.find((m) => m.module.id === activeMod.id);
      const card = el("div", "build-card active-step");
      const badgeRow = el("div", "build-badges");
      const status = modRec?.status ?? "planned";
      badgeRow.append(
        el("span", `bp-status-pill ${status}`, status.toUpperCase()),
        el("span", "build-pill subtle", activeMod.layer),
        el("span", "build-pill subtle", activeMod.role),
      );
      card.append(
        badgeRow,
        el("div", "bp-mod-path-title", activeMod.path),
        el("p", "build-why", activeMod.intent),
      );

      if (modRec && modRec.expectedFunctions.length > 0) {
        const fnList = el("div", "build-rel-row");
        fnList.append(el("span", "build-rel-label", "Functions:"));
        for (const fn of modRec.expectedFunctions) {
          const done = modRec.implementedFunctions.includes(fn);
          fnList.append(
            el("span", `bp-fn-chip${done ? " done" : ""}`, `${done ? "✓ " : ""}${fn}()`),
          );
        }
        card.append(fnList);
      }

      const incoming = bp.links.filter((l) => l.to === activeMod.id);
      const outgoing = bp.links.filter((l) => l.from === activeMod.id);
      if (incoming.length > 0) {
        const row = el("div", "build-rel-row");
        row.append(el("span", "build-rel-label", "Imports from:"));
        for (const l of incoming) {
          const prov = bp.modules.find((m) => m.id === l.from);
          row.append(
            button(
              basename(prov?.path ?? l.from),
              () => {
                selectedModId = l.from;
                renderAll(false);
              },
              "build-chip",
            ),
          );
        }
        card.append(row);
      }
      if (outgoing.length > 0) {
        const row = el("div", "build-rel-row");
        row.append(el("span", "build-rel-label", "Supplies to:"));
        for (const l of outgoing) {
          const cons = bp.modules.find((m) => m.id === l.to);
          row.append(
            button(
              basename(cons?.path ?? l.to),
              () => {
                selectedModId = l.to;
                renderAll(false);
              },
              "build-chip unlock",
            ),
          );
        }
        card.append(row);
      }

      const modBtnRow = el("div", "bp-mod-actions");
      if (modRec?.matchedModuleId) {
        const matchedId = modRec.matchedModuleId;
        modBtnRow.append(
          button("Inspect code", () => actions.inspectCode(matchedId), "guide-action-btn"),
        );
      }
      modBtnRow.append(
        button(
          "Delete module",
          () => {
            const nextModules = bp.modules.filter((m) => m.id !== activeMod.id);
            const nextLinks = bp.links.filter(
              (l) => l.from !== activeMod.id && l.to !== activeMod.id,
            );
            selectedModId = nextModules[0]?.id;
            void persist({ ...bp, modules: nextModules, links: nextLinks }, true);
          },
          "bp-danger-btn",
        ),
      );
      card.append(modBtnRow);
      body.append(card);
    }

    // 3. Add Module Form
    const addDetails = el("details", "bp-section");
    addDetails.open = bp.modules.length === 0;
    addDetails.append(el("summary", "bp-section-head", "+ Add planned module"));
    const modForm = el("div", "bp-form");
    const pathInput = document.createElement("input");
    pathInput.className = "bp-input";
    pathInput.placeholder = "src/services/billing.ts";
    pathInput.setAttribute("aria-label", "Planned module path");

    const layerRow = el("div", "bp-form-grid");
    const layerInput = document.createElement("input");
    layerInput.className = "bp-input";
    layerInput.placeholder = "Layer (e.g. core, services)";
    layerInput.value = bp.layers[0] ?? "core";
    layerInput.setAttribute("aria-label", "Module layer");

    const roleSelect = document.createElement("select");
    roleSelect.className = "build-select";
    roleSelect.setAttribute("aria-label", "Module role");
    for (const r of ROLES) {
      const opt = document.createElement("option");
      opt.value = r.value;
      opt.textContent = r.label;
      roleSelect.append(opt);
    }
    layerRow.append(layerInput, roleSelect);

    const intentInput = document.createElement("input");
    intentInput.className = "bp-input";
    intentInput.placeholder = "Responsibility / intent in plain English";
    intentInput.setAttribute("aria-label", "Module intent");

    const fnsInput = document.createElement("input");
    fnsInput.className = "bp-input";
    fnsInput.placeholder = "Planned functions (optional, comma-separated)";
    fnsInput.setAttribute("aria-label", "Planned functions");

    const addModBtn = button(
      "Add module to blueprint",
      () => {
        const cleanPath = pathInput.value.trim().replaceAll("\\", "/").replace(/^\.\//, "");
        const cleanLayer = layerInput.value.trim() || "core";
        const cleanIntent = intentInput.value.trim() || `Implements ${basename(cleanPath)}.`;
        if (!cleanPath) {
          errorMsg = "Enter a relative file path (e.g. src/core/model.ts).";
          renderSidebar();
          return;
        }
        const existingIds = new Set(bp.modules.map((m) => m.id));
        const id = slugifyId(cleanPath, existingIds);
        const fns = fnsInput.value
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .map((name) => ({ name, intent: `Implements ${name}.` }));
        const newMod: BlueprintModule = {
          id,
          path: cleanPath,
          layer: cleanLayer,
          role: (roleSelect.value as BlueprintRole) || "service",
          intent: cleanIntent,
          ...(fns.length > 0 ? { functions: fns } : {}),
        };
        const nextLayers = bp.layers.includes(cleanLayer) ? bp.layers : [...bp.layers, cleanLayer];
        selectedModId = id;
        void persist({ ...bp, layers: nextLayers, modules: [...bp.modules, newMod] }, true);
      },
      "guide-action-btn primary",
    );
    modForm.append(pathInput, layerRow, intentInput, fnsInput, addModBtn);
    addDetails.append(modForm);
    body.append(addDetails);

    // 4. Add Supply Link Form
    if (bp.modules.length >= 2) {
      const linkDetails = el("details", "bp-section");
      linkDetails.append(el("summary", "bp-section-head", `+ Supply links (${bp.links.length})`));
      const linkForm = el("div", "bp-form");
      const fromSel = document.createElement("select");
      fromSel.className = "build-select";
      fromSel.setAttribute("aria-label", "Provider module");
      const toSel = document.createElement("select");
      toSel.className = "build-select";
      toSel.setAttribute("aria-label", "Consumer module");
      for (const m of bp.modules) {
        const o1 = document.createElement("option");
        o1.value = m.id;
        o1.textContent = `From: ${m.path}`;
        fromSel.append(o1);
        const o2 = document.createElement("option");
        o2.value = m.id;
        o2.textContent = `To: ${m.path}`;
        toSel.append(o2);
      }
      if (bp.modules[1]) toSel.value = bp.modules[1].id;
      const reasonInput = document.createElement("input");
      reasonInput.className = "bp-input";
      reasonInput.placeholder = "What it supplies (optional)";
      reasonInput.setAttribute("aria-label", "Supply link reason");

      linkForm.append(
        fromSel,
        toSel,
        reasonInput,
        button(
          "Connect supply link",
          () => {
            if (fromSel.value === toSel.value) {
              errorMsg = "Provider and consumer must be different modules.";
              renderSidebar();
              return;
            }
            const exists = bp.links.some((l) => l.from === fromSel.value && l.to === toSel.value);
            if (exists) return;
            const reason = reasonInput.value.trim();
            void persist(
              {
                ...bp,
                links: [
                  ...bp.links,
                  { from: fromSel.value, to: toSel.value, ...(reason ? { reason } : {}) },
                ],
              },
              false,
            );
          },
          "guide-action-btn",
        ),
      );
      if (bp.links.length > 0) {
        const list = el("div", "bp-mini-list");
        for (const l of bp.links) {
          const row = el("div", "bp-mini-row");
          const p = bp.modules.find((m) => m.id === l.from)?.path ?? l.from;
          const c = bp.modules.find((m) => m.id === l.to)?.path ?? l.to;
          row.append(
            el("span", "bp-mini-text", `${basename(p)} → ${basename(c)}`),
            button(
              "×",
              () => {
                void persist(
                  {
                    ...bp,
                    links: bp.links.filter((x) => !(x.from === l.from && x.to === l.to)),
                  },
                  false,
                );
              },
              "bp-mini-del",
            ),
          );
          list.append(row);
        }
        linkForm.append(list);
      }
      linkDetails.append(linkForm);
      body.append(linkDetails);
    }

    // 5. Architectural Guardrails
    const ruleDetails = el("details", "bp-section");
    ruleDetails.append(el("summary", "bp-section-head", `Guardrails (${bp.rules.length})`));
    const ruleForm = el("div", "bp-form");
    const ruleGrid = el("div", "bp-form-grid");
    const rFrom = document.createElement("input");
    rFrom.className = "bp-input";
    rFrom.placeholder = "Forbid layer/folder (e.g. core)";
    rFrom.setAttribute("aria-label", "Forbidden consumer layer or folder");
    const rTo = document.createElement("input");
    rTo.className = "bp-input";
    rTo.placeholder = "↛ target (e.g. ui)";
    rTo.setAttribute("aria-label", "Forbidden provider layer or folder");
    ruleGrid.append(rFrom, rTo);
    const rReason = document.createElement("input");
    rReason.className = "bp-input";
    rReason.placeholder = "Reason (e.g. Core stays UI-independent)";
    rReason.setAttribute("aria-label", "Guardrail reason");
    ruleForm.append(
      ruleGrid,
      rReason,
      button(
        "Add guardrail",
        () => {
          const f = rFrom.value.trim();
          const t = rTo.value.trim();
          if (!f || !t) return;
          void persist(
            {
              ...bp,
              rules: [
                ...bp.rules,
                { from: f, to: t, reason: rReason.value.trim() || `${f} must not depend on ${t}.` },
              ],
            },
            false,
          );
        },
        "guide-action-btn",
      ),
    );
    if (bp.rules.length > 0) {
      const list = el("div", "bp-mini-list");
      bp.rules.forEach((rule, idx) => {
        const row = el("div", "bp-mini-row");
        row.append(
          el("span", "bp-mini-text", `${rule.from} ↛ ${rule.to}`),
          button(
            "×",
            () => {
              void persist({ ...bp, rules: bp.rules.filter((_, i) => i !== idx) }, false);
            },
            "bp-mini-del",
          ),
        );
        list.append(row);
      });
      ruleForm.append(list);
    }
    ruleDetails.append(ruleForm);
    body.append(ruleDetails);

    // 6. Unplanned Drift Files (1-click Adopt)
    if (rec && rec.unplanned.length > 0) {
      const driftDetails = el("details", "bp-section");
      driftDetails.append(
        el("summary", "bp-section-head", `Unplanned files (${rec.unplanned.length})`),
      );
      const list = el("div", "bp-mini-list");
      for (const drift of rec.unplanned.slice(0, 12)) {
        const row = el("div", "bp-mini-row");
        const nameEl = el("span", "bp-mini-text", drift.path);
        nameEl.title = drift.path;
        row.append(
          nameEl,
          button(
            "Adopt",
            () => {
              const existingIds = new Set(bp.modules.map((m) => m.id));
              const layer = drift.path.split("/")[0] || bp.layers[0] || "core";
              const newMod: BlueprintModule = {
                id: slugifyId(drift.path, existingIds),
                path: drift.path,
                layer,
                role: "service",
                intent: `Adopted existing module ${basename(drift.path)}.`,
              };
              const nextLayers = bp.layers.includes(layer) ? bp.layers : [...bp.layers, layer];
              selectedModId = newMod.id;
              void persist({ ...bp, layers: nextLayers, modules: [...bp.modules, newMod] }, true);
            },
            "build-chip",
          ),
        );
        list.append(row);
      }
      driftDetails.append(list);
      body.append(driftDetails);
    }
  }

  function renderAll(refit: boolean) {
    if (!active) return;
    renderSidebar();
    drawCanvas(refit);
  }

  async function refreshFromDisk(refit = false) {
    if (!active) return;
    req?.abort();
    const controller = new AbortController();
    req = controller;
    try {
      const res = await blueprintQuery(controller.signal);
      if (controller.signal.aborted || !active) return;
      const changed = res.stamp !== lastStamp || !blueprint;
      lastStamp = res.stamp;
      blueprint = res.blueprint;
      reconciliation = res.reconciliation;
      errorMsg = "";
      if (changed || refit) renderAll(refit);
      else renderSidebar();
    } catch (err) {
      if (controller.signal.aborted || !active) return;
      errorMsg = err instanceof Error ? err.message : "Could not load blueprint.";
      renderSidebar();
    }
  }

  return {
    activate(model: Graph) {
      currentModel = model;
      active = true;
      saveState = "";
      errorMsg = "";
      void refreshFromDisk(true);
    },
    deactivate() {
      active = false;
      req?.abort();
    },
    poll(model: Graph) {
      currentModel = model;
      if (active) void refreshFromDisk(false);
    },
    active: () => active,
  };
}
