import {
  answerMapQuestion,
  buildRepoTour,
  discoverPlatformFeatures,
  type GuideAction,
  type GuideAnswer,
  type PlatformFeature,
  type RepoTour,
} from "@codemap/air";
import { button, el, get } from "./dom.js";
import type { Graph } from "./graph.js";

export interface GuidePanelActions {
  onSpotlight: (keys: ReadonlySet<string> | undefined) => void;
  runAction: (action: GuideAction) => void;
}

export function guidePanel(actions: GuidePanelActions) {
  const panel = get("guide-panel");
  const toggle = get("guide");
  const queryInput = get("guide-query");
  const askBtn = get("guide-ask");
  const chipsEl = get("guide-chips");
  const answerEl = get("guide-answer");
  const tourEl = get("guide-tour");

  let openState = false;
  let currentModel: Graph | undefined;
  let cachedFeatures: readonly PlatformFeature[] = [];
  let tour: RepoTour | undefined;
  let stepIndex = 0;
  let currentAnswer: GuideAnswer | undefined;

  function applySpotlight(keys: readonly string[]) {
    if (!openState || !currentModel) {
      actions.onSpotlight(undefined);
      return;
    }
    if (!keys.length) {
      actions.onSpotlight(undefined);
      return;
    }
    const set = new Set(keys);
    // Avoid dimming when a Big Picture step highlights every top-level group.
    const allGroups = [...currentModel.groups.keys()];
    if (
      allGroups.length > 0 &&
      allGroups.every((k) => set.has(k)) &&
      set.size === allGroups.length
    ) {
      actions.onSpotlight(undefined);
      return;
    }
    actions.onSpotlight(set);
  }

  function renderAnswer() {
    answerEl.replaceChildren();
    if (!currentAnswer) {
      answerEl.hidden = true;
      return;
    }
    answerEl.hidden = false;
    const card = el("div", "guide-answer-card");
    const head = el("div", "guide-answer-head");
    head.append(
      el("strong", "guide-answer-title", currentAnswer.title),
      button(
        "Clear",
        () => {
          currentAnswer = undefined;
          renderAnswer();
          syncTourSpotlight();
        },
        "guide-clear",
      ),
    );
    card.append(head, el("p", "guide-answer-text", currentAnswer.answer));

    if (currentAnswer.bullets.length) {
      const ul = el("ul", "guide-bullets");
      for (const b of currentAnswer.bullets) {
        ul.append(el("li", "", b));
      }
      card.append(ul);
    }

    if (currentAnswer.actions.length) {
      const row = el("div", "guide-actions");
      for (const act of currentAnswer.actions) {
        row.append(button(act.label, () => actions.runAction(act), "guide-action-btn"));
      }
      card.append(row);
    }
    answerEl.append(card);
  }

  function syncTourSpotlight() {
    const step = tour?.steps[stepIndex];
    if (step) applySpotlight(step.highlights);
    else actions.onSpotlight(undefined);
  }

  function renderTour() {
    tourEl.replaceChildren();
    if (!tour?.steps.length) return;
    const total = tour.steps.length;
    if (stepIndex >= total) stepIndex = 0;
    const step = tour.steps[stepIndex];
    if (!step) return;

    const head = el("div", "guide-tour-head");
    head.append(
      el("span", "guide-step-pill", `Step ${step.step} of ${total}`),
      el("span", "guide-chapter-pill", step.chapter),
    );

    const dots = el("div", "guide-dots");
    tour.steps.forEach((s, idx) => {
      const dot = button(
        String(s.step),
        () => {
          stepIndex = idx;
          currentAnswer = undefined;
          renderAnswer();
          renderTour();
          syncTourSpotlight();
        },
        idx === stepIndex ? "guide-dot active" : "guide-dot",
      );
      dot.title = `${s.chapter}: ${s.title}`;
      dots.append(dot);
    });

    const card = el("div", "guide-tour-card");
    card.append(
      head,
      el("h3", "guide-tour-title", step.title),
      el("p", "guide-tour-narrative", step.narrative),
    );

    if (step.action) {
      const act = step.action;
      card.append(el("div", "guide-actions"));
      card.lastElementChild?.append(
        button(act.label, () => actions.runAction(act), "guide-action-btn primary"),
      );
    }

    const nav = el("div", "guide-tour-nav");
    const prev = button(
      "Previous",
      () => {
        stepIndex = (stepIndex - 1 + total) % total;
        currentAnswer = undefined;
        renderAnswer();
        renderTour();
        syncTourSpotlight();
      },
      "guide-nav-btn",
      "back",
    );
    const next = button(
      stepIndex === total - 1 ? "Start over" : "Next step",
      () => {
        stepIndex = (stepIndex + 1) % total;
        currentAnswer = undefined;
        renderAnswer();
        renderTour();
        syncTourSpotlight();
      },
      "guide-nav-btn",
      "arrow",
    );
    nav.append(prev, dots, next);

    tourEl.append(el("div", "guide-section-head", "Codebase Tour"), card, nav);
  }

  function renderChips() {
    chipsEl.replaceChildren();
    const topFeature = cachedFeatures.find((f) => f.category === "surface") ?? cachedFeatures[0];
    const prompts = [
      "Where does it start?",
      "Most important files?",
      "Any misplaced files?",
      ...(topFeature ? [`How does ${topFeature.title} work?`] : []),
      "What just changed?",
    ];
    for (const prompt of prompts) {
      chipsEl.append(
        button(
          prompt,
          () => {
            if (queryInput instanceof HTMLInputElement) queryInput.value = prompt;
            ask(prompt);
          },
          "guide-chip",
        ),
      );
    }
  }

  function ask(raw: string) {
    if (!currentModel) return;
    const q = raw.trim();
    if (!q) return;
    currentAnswer = answerMapQuestion(
      q,
      currentModel.index,
      currentModel.intent,
      currentModel.folders,
      cachedFeatures,
    );
    renderAnswer();
    applySpotlight(currentAnswer.highlights);
  }

  let savedRevision = "";
  function open(model: Graph) {
    const sameRev = savedRevision === model.index.revision && !!tour;
    currentModel = model;
    savedRevision = model.index.revision;
    openState = true;
    panel.hidden = false;
    toggle.setAttribute("aria-pressed", "true");
    if (!sameRev) {
      cachedFeatures = discoverPlatformFeatures(model.index, model.intent);
      tour = buildRepoTour(model.index, model.intent, model.folders, cachedFeatures);
      stepIndex = 0;
      currentAnswer = undefined;
      if (queryInput instanceof HTMLInputElement) queryInput.value = "";
    }
    renderChips();
    renderAnswer();
    renderTour();
    if (currentAnswer) applySpotlight(currentAnswer.highlights);
    else syncTourSpotlight();
  }

  function close() {
    if (!openState) return;
    openState = false;
    panel.hidden = true;
    toggle.setAttribute("aria-pressed", "false");
    actions.onSpotlight(undefined);
  }

  askBtn.onclick = () => {
    if (queryInput instanceof HTMLInputElement) ask(queryInput.value);
  };
  if (queryInput instanceof HTMLInputElement) {
    queryInput.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        ask(queryInput.value);
      }
    };
  }
  get("exit-guide").onclick = close;

  return {
    open,
    close,
    active: () => openState,
  };
}
