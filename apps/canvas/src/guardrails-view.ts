import {
  type BoundaryRule,
  evaluateGuardrails,
  formatCodemapPolicyJson,
  type GuardrailReport,
  suggestStarterGuardrails,
} from "@codemap/air";
import { savePolicyBoundaries } from "./data.js";
import { button, el } from "./dom.js";
import type { FlowDirection, Graph } from "./graph.js";

export interface GuardrailOverlay {
  readonly violatedNodes: ReadonlySet<string>;
  readonly violatedEdges: ReadonlySet<string>;
}

export interface GuardrailsActions {
  onOverlay: (overlay: GuardrailOverlay | undefined) => void;
  currentFlow: () => FlowDirection;
}

function downloadText(name: string, text: string) {
  const blob = new Blob([text], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = el("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}

export function guardrailsView(container: HTMLElement, actions: GuardrailsActions) {
  let currentModel: Graph | undefined;
  let loadedRevision: string | undefined;
  let rules: BoundaryRule[] = [];
  let selectedRuleIndex: number | undefined;
  let draftFrom = "";
  let draftTo = "";
  let draftLevel: "required" | "advisory" = "required";
  let draftReason = "";
  let formError = "";
  let saveMessage = "";
  let saving = false;
  let copyTimer: number | undefined;
  let saveReq: AbortController | undefined;

  function emitOverlay(report?: GuardrailReport) {
    if (!currentModel || !report) {
      actions.onOverlay(undefined);
      return;
    }
    const activeViolations =
      selectedRuleIndex !== undefined
        ? (report.rules[selectedRuleIndex]?.violations ?? [])
        : report.violations;
    if (!activeViolations.length) {
      actions.onOverlay(undefined);
      return;
    }
    const flow = actions.currentFlow();
    const violatedNodes = new Set<string>();
    const violatedEdges = new Set<string>();
    for (const v of activeViolations) {
      violatedNodes.add(v.fromId);
      violatedNodes.add(v.toId);
      const fromGroup = currentModel.owners.get(v.fromId)?.key;
      const toGroup = currentModel.owners.get(v.toId)?.key;
      if (fromGroup) violatedNodes.add(fromGroup);
      if (toGroup) violatedNodes.add(toGroup);
      // Supply-flow direction ("provides"): provider (toId) -> consumer (fromId)
      const edgeFrom = flow === "provides" ? v.toId : v.fromId;
      const edgeTo = flow === "provides" ? v.fromId : v.toId;
      violatedEdges.add(`${edgeFrom}\0${edgeTo}`);
      if (fromGroup && toGroup && fromGroup !== toGroup) {
        const gFrom = flow === "provides" ? toGroup : fromGroup;
        const gTo = flow === "provides" ? fromGroup : toGroup;
        violatedEdges.add(`${gFrom}\0${gTo}`);
      }
    }
    actions.onOverlay({ violatedNodes, violatedEdges });
  }

  function render() {
    container.replaceChildren();
    if (!currentModel) return;
    const model = currentModel;
    const report = evaluateGuardrails(model.index, rules);
    emitOverlay(report);

    // 1. Live Guardrail Status Summary
    const summaryBar = el(
      "div",
      `guard-summary${report.violations.length > 0 ? " has-violations" : ""}`,
    );
    if (!rules.length) {
      summaryBar.textContent =
        "No boundary rules configured yet. Add a starter guardrail or define a custom rule below.";
    } else if (!report.violations.length) {
      summaryBar.textContent = `All ${rules.length} ${rules.length === 1 ? "guardrail passes" : "guardrails pass"} cleanly (0 violations).`;
    } else {
      summaryBar.textContent = `${report.violations.length} ${report.violations.length === 1 ? "violation" : "violations"} detected (${report.requiredViolations} required · ${report.advisoryViolations} advisory).`;
    }
    container.append(summaryBar);

    // 2. Visual Rule Builder Form
    const scopes = [
      ...new Set([...model.groups.keys(), ...model.folders.folderOrder].filter((s) => s !== ".")),
    ].sort();

    const datalist = el("datalist");
    datalist.id = "guardrail-scopes";
    for (const s of scopes) datalist.append(new Option(s));

    const formCard = el("div", "guard-card");
    formCard.append(el("div", "guard-sec-head", "Add boundary rule"));

    const fromInput = el("input", "guard-input");
    fromInput.type = "text";
    fromInput.setAttribute("list", "guardrail-scopes");
    fromInput.placeholder = "Source folder/package (e.g. packages/air)";
    fromInput.setAttribute("aria-label", "Source folder or package");
    fromInput.value = draftFrom;
    fromInput.oninput = () => {
      draftFrom = fromInput.value;
    };

    const toInput = el("input", "guard-input");
    toInput.type = "text";
    toInput.setAttribute("list", "guardrail-scopes");
    toInput.placeholder = "Must NOT import (e.g. apps/canvas)";
    toInput.setAttribute("aria-label", "Forbidden target folder or package");
    toInput.value = draftTo;
    toInput.oninput = () => {
      draftTo = toInput.value;
    };

    const row2 = el("div", "guard-row-inline");
    const levelSelect = el("select", "guard-select");
    levelSelect.setAttribute("aria-label", "Guardrail severity");
    levelSelect.append(
      new Option("Required (CI block)", "required", false, draftLevel === "required"),
      new Option("Advisory (warning)", "advisory", false, draftLevel === "advisory"),
    );
    levelSelect.onchange = () => {
      draftLevel = levelSelect.value === "advisory" ? "advisory" : "required";
    };

    const addBtn = button(
      "Add rule",
      () => {
        const from = draftFrom.trim();
        const to = draftTo.trim();
        if (!from || !to) {
          formError = "Choose both source and forbidden target paths.";
          render();
          return;
        }
        if (from === to) {
          formError = "Source and target cannot be identical.";
          render();
          return;
        }
        formError = "";
        rules = [
          ...rules,
          {
            from,
            to,
            level: draftLevel,
            reason: draftReason.trim() || `${from} must not import ${to}.`,
          },
        ];
        selectedRuleIndex = rules.length - 1;
        draftFrom = "";
        draftTo = "";
        draftReason = "";
        render();
      },
      "guard-add-btn",
      "shield",
    );
    row2.append(levelSelect, addBtn);

    const reasonInput = el("input", "guard-input");
    reasonInput.type = "text";
    reasonInput.placeholder = "Reason (optional, e.g. Keep core UI-free)";
    reasonInput.setAttribute("aria-label", "Rule reason");
    reasonInput.value = draftReason;
    reasonInput.oninput = () => {
      draftReason = reasonInput.value;
    };

    formCard.append(
      el("span", "guard-field-lbl", "From (importer)"),
      fromInput,
      el("span", "guard-field-lbl", "Must NOT import (provider)"),
      toInput,
      reasonInput,
      row2,
      datalist,
    );
    if (formError) formCard.append(el("div", "refactor-error", formError));
    container.append(formCard);

    // 3. Active Rules List
    if (report.rules.length) {
      const activeSec = el("div", "guard-section");
      activeSec.append(el("div", "guard-sec-head", `Active guardrails (${report.rules.length})`));
      for (const item of report.rules) {
        const isSelected = selectedRuleIndex === item.ruleIndex;
        const card = el(
          "div",
          `guard-rule-card${item.status === "violated" ? " violated" : " clean"}${isSelected ? " selected" : ""}`,
        );
        const top = el("div", "guard-rule-top");
        const routeBtn = el("button", "guard-rule-route");
        routeBtn.type = "button";
        routeBtn.textContent = `${item.rule.from} ↛ ${item.rule.to}`;
        routeBtn.title = "Click to highlight this rule's violations on the map";
        routeBtn.onclick = () => {
          selectedRuleIndex = selectedRuleIndex === item.ruleIndex ? undefined : item.ruleIndex;
          render();
        };
        const statusPill = el(
          "span",
          `guard-pill ${item.status}`,
          item.status === "clean"
            ? "Clean ✓"
            : `${item.matchCount} ${item.matchCount === 1 ? "violation" : "violations"}`,
        );
        const rm = button(
          "",
          () => {
            rules = rules.filter((_, i) => i !== item.ruleIndex);
            if (selectedRuleIndex === item.ruleIndex) selectedRuleIndex = undefined;
            render();
          },
          "refactor-remove",
          "x",
        );
        rm.title = "Remove rule";
        rm.setAttribute("aria-label", "Remove rule");
        top.append(routeBtn, statusPill, rm);

        const meta = el(
          "div",
          "guard-rule-meta",
          `${item.rule.level === "required" ? "Required · CI block" : "Advisory"} — ${item.rule.reason}`,
        );
        card.append(top, meta);

        if (item.violations.length) {
          const vList = el("div", "guard-viol-list");
          for (const v of item.violations.slice(0, 6)) {
            vList.append(el("div", "guard-viol-item", `${v.fromPath} → ${v.toPath}`));
          }
          if (item.violations.length > 6) {
            vList.append(el("div", "guard-viol-more", `+ ${item.violations.length - 6} more`));
          }
          card.append(vList);
        }
        activeSec.append(card);
      }

      // Persist / Export codemap.json footer
      const exportRow = el("div", "refactor-export-row");
      const saveBtn = button(
        saving ? "Saving…" : "Save to codemap.json",
        () => {
          if (saving) return;
          saveReq?.abort();
          const controller = new AbortController();
          saveReq = controller;
          saving = true;
          formError = "";
          saveMessage = "";
          render();
          void savePolicyBoundaries(rules, controller.signal)
            .then((res) => {
              if (controller.signal.aborted) return;
              saving = false;
              rules = [...res.boundaries];
              saveMessage = `Saved ${res.boundaries.length} ${res.boundaries.length === 1 ? "rule" : "rules"} to ${res.file} ✓`;
              render();
            })
            .catch((err) => {
              if (controller.signal.aborted) return;
              saving = false;
              formError = err instanceof Error ? err.message : "Could not save codemap.json.";
              render();
            });
        },
        "guide-action-btn primary",
        "save",
      );
      if (saving) saveBtn.setAttribute("disabled", "true");

      const copyBtn = button(
        "Copy JSON",
        () => {
          const json = formatCodemapPolicyJson(rules);
          void navigator.clipboard?.writeText(json).then(() => {
            const span = copyBtn.querySelector(".label");
            if (span) span.textContent = "Copied ✓";
            window.clearTimeout(copyTimer);
            copyTimer = window.setTimeout(() => {
              if (span) span.textContent = "Copy JSON";
            }, 1800);
          });
        },
        "guide-action-btn",
        "code",
      );
      const dlBtn = button(
        "Download",
        () => downloadText("codemap.json", formatCodemapPolicyJson(rules)),
        "guide-action-btn",
        "save",
      );
      exportRow.append(saveBtn, copyBtn, dlBtn);
      activeSec.append(exportRow);
      if (saveMessage) activeSec.append(el("div", "bp-save-note", saveMessage));
      container.append(activeSec);
    }

    // 4. Starter Guardrail Suggestions
    const starters = suggestStarterGuardrails(model.index, model.intent, model.folders, rules, 5);
    if (starters.length) {
      const sSec = el("div", "guard-section");
      sSec.append(el("div", "guard-sec-head", "Starter guardrails for this repo"));
      for (const s of starters) {
        const row = el("div", "guard-starter-card");
        const top = el("div", "guard-starter-top");
        top.append(
          el("span", "guard-starter-tag", s.template),
          el(
            "span",
            `guard-pill ${s.currentViolations === 0 ? "clean" : "violated"}`,
            s.currentViolations === 0 ? "0 violations" : `${s.currentViolations} existing`,
          ),
        );
        const route = el("div", "guard-starter-route", `${s.from} ↛ ${s.to}`);
        const reason = el("div", "guard-starter-reason", s.reason);
        const addStarter = button(
          "+ Add guardrail",
          () => {
            rules = [...rules, { from: s.from, to: s.to, level: s.level, reason: s.reason }];
            selectedRuleIndex = undefined;
            render();
          },
          "guard-starter-btn",
        );
        row.append(top, route, reason, addStarter);
        sSec.append(row);
      }
      container.append(sSec);
    }
  }

  function load(model: Graph, existingBoundaries: readonly BoundaryRule[], hydrated = true) {
    currentModel = model;
    if (loadedRevision !== model.index.revision) {
      if (hydrated) loadedRevision = model.index.revision;
      rules = existingBoundaries.map((b) => ({ ...b }));
      selectedRuleIndex = undefined;
    }
    render();
  }

  function prefill(from: string, to: string, reason?: string) {
    draftFrom = from;
    draftTo = to;
    draftLevel = "required";
    draftReason = reason ?? `${from} must not import ${to}.`;
    formError = "";
    render();
  }

  return {
    load,
    prefill,
    render,
    refreshOverlay() {
      if (currentModel) emitOverlay(evaluateGuardrails(currentModel.index, rules));
    },
    clearOverlay() {
      actions.onOverlay(undefined);
    },
  };
}
