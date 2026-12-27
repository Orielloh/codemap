import type { FunctionTrace, Step, TraceQuery } from "@codemap/air";
import { coveragePanel } from "./coverage.js";
import { trace } from "./data.js";
import { button, el, get } from "./dom.js";
import { basename, type Graph } from "./graph.js";
import { runtimePanel } from "./runtime.js";
import { moduleOf, type RuntimeOverlay, type TraceSelection } from "./trace-map.js";
import { traceSource } from "./trace-source.js";

const stepLabels: Record<Step["kind"], string> = {
  entry: "Start",
  parameter: "Param",
  call: "Calls",
  decision: "Branch",
  return: "Returns",
  throw: "Throws",
  await: "Awaits",
  bind: "Assigns",
  write: "Updates",
  unresolved: "Dynamic",
  boundary: "Callback",
};

const keyStepKinds = new Set<Step["kind"]>([
  "entry",
  "call",
  "decision",
  "return",
  "throw",
  "await",
  "boundary",
]);

function name(model: Graph, id: string) {
  return model.symbols.get(id)?.symbol.name ?? id;
}

function row(step: Step, select: () => void) {
  const item = button("", select, "operation");
  const guard = step.guards.at(-1);
  const title = el("span", "operation-kind", stepLabels[step.kind]);
  if (guard) title.append(el("small", "", guard.branch));
  item.replaceChildren(title, el("span", "label", step.label));
  item.title = step.label;
  item.dataset["kind"] = step.kind;
  return item;
}

export function tracePanel(highlight: (selection: TraceSelection | undefined) => void) {
  const flow = get("flow"),
    proof = get("proof"),
    list = get("steps"),
    summary = get("trace-summary");
  const source = traceSource();
  const dialog = document.querySelector("dialog#choices");
  const direction = get("direction");
  const tabs = get("trace-tabs");
  let request: AbortController | undefined;
  let selection: TraceSelection | undefined;
  let result: FunctionTrace | undefined;
  let focus: HTMLElement | undefined;
  const buttons = new Map<string, HTMLElement>();
  const coverage = get("coverage"),
    toggle = get("coverage-toggle");
  let evaluation: ReturnType<typeof coveragePanel> | undefined;
  const runtime = get("runtime"),
    playback = get("runtime-toggle");
  let player: ReturnType<typeof runtimePanel> | undefined;
  let showAllSteps = false;
  function showMode(mode: "coverage" | "runtime" | "logic") {
    player?.pause();
    coverage.hidden = mode !== "coverage";
    runtime.hidden = mode !== "runtime";
    list.hidden = summary.hidden = get("trace-actions").hidden = mode !== "logic";
    toggle.setAttribute("aria-pressed", String(!coverage.hidden));
    playback.setAttribute("aria-pressed", String(!runtime.hidden));
    if (mode !== "runtime" && selection?.runtime) {
      const { runtime: _, ...rest } = selection;
      selection = rest;
      highlight(selection);
    }
    if (mode === "logic" && selection)
      buttons.get(selection.active.id)?.scrollIntoView({ block: "nearest" });
  }
  function clearAnalysis() {
    showMode("logic");
    player = undefined;
    runtime.replaceChildren();
    evaluation = undefined;
    coverage.replaceChildren();
    playback.hidden = toggle.hidden = true;
  }
  playback.onclick = () => {
    if (!selection || !result) return;
    player ??= runtimePanel(runtime, selection.model, result, (step, open, overlay) =>
      choose([step], open ? "inspect" : "play", overlay),
    );
    showMode(runtime.hidden ? "runtime" : "logic");
    if (!runtime.hidden) player.sync();
  };
  toggle.onclick = () => {
    if (!selection || !result) return;
    evaluation ??= coveragePanel(coverage, selection.model, result, (step) => choose([step]));
    evaluation.select(selection.active.id);
    showMode(coverage.hidden ? "coverage" : "logic");
  };
  function tab(view: string) {
    tabs.parentElement?.setAttribute("data-view", view);
    for (const id of ["logic", "map", "source"])
      get(id + "-tab").setAttribute("aria-pressed", String(id === view));
  }
  for (const id of ["logic", "map", "source"]) get(id + "-tab").onclick = () => tab(id);
  function close() {
    if (flow.hidden) return;
    request?.abort();
    clearAnalysis();
    source.clear();
    if (dialog instanceof HTMLDialogElement) dialog.close();
    tabs.hidden = flow.hidden = proof.hidden = true;
    get("trace").setAttribute("aria-pressed", "false");
    tabs.parentElement?.removeAttribute("data-view");
    selection = undefined;
    result = undefined;
    list.replaceChildren();
    buttons.clear();
    highlight(undefined);
    focus?.focus({ preventScroll: true });
  }
  get("stop").onclick = get("end-trace").onclick = close;

  function choose(
    matches: readonly Step[],
    origin: "manual" | "inspect" | "play" = "manual",
    overlay?: RuntimeOverlay,
  ) {
    if (!selection || !(dialog instanceof HTMLDialogElement)) return;
    const active = matches[0];
    if (matches.length !== 1 || !active) {
      const choices = get("matches");
      choices.replaceChildren();
      if (!active) choices.append(el("p", "", "No matching operation in this slice."));
      for (const step of matches) {
        const option = row(step, () => {
          dialog.close();
          choose([step]);
        });
        option.prepend(el("small", "", name(selection.model, step.symbol)));
        choices.append(option);
      }
      dialog.showModal();
      return;
    }
    const nextRuntime = runtime.hidden ? undefined : (overlay ?? selection.runtime);
    const { runtime: _, ...baseSelection } = selection;
    selection = nextRuntime
      ? { ...baseSelection, active, runtime: nextRuntime }
      : { ...baseSelection, active };
    if (origin === "manual" && !runtime.hidden) player?.follow(active);
    evaluation?.select(active.id);
    for (const step of selection.steps) {
      const item = buttons.get(step.id);
      item?.setAttribute("aria-current", String(step.id === active.id));
      item?.classList.toggle(
        "affected",
        step.guards.some((g) => g.decision === active.id),
      );
    }
    buttons.get(active.id)?.scrollIntoView({ block: "nearest" });
    const slice = get("slice");
    const canSlice = !!result?.slice || active.kind !== "entry";
    slice.toggleAttribute("disabled", !canSlice);
    slice.title = canSlice ? "Follow data and control inputs" : "Select an operation to slice";
    get("pivot").toggleAttribute(
      "disabled",
      active.kind !== "call" && active.symbol === result?.entry && result.direction === "forward",
    );
    highlight(selection);
    if (origin !== "play" && matchMedia("(max-width: 1050px)").matches) tab("source");
    void source.show(selection);
  }

  function renderStepList(
    model: Graph,
    steps: readonly Step[],
    included: boolean,
    truncated: boolean,
  ) {
    const visible =
      included || showAllSteps ? steps : steps.filter((step) => keyStepKinds.has(step.kind));
    const shown = visible.length ? visible : steps;
    const summaryText =
      !included && shown.length < steps.length
        ? `${shown.length} key steps (${steps.length} total)`
        : `${shown.length} ${shown.length === 1 ? "step" : "steps"}`;
    summary.replaceChildren(el("span", "", summaryText));
    if (!included && steps.some((step) => !keyStepKinds.has(step.kind))) {
      summary.append(
        button(
          showAllSteps ? "Key steps only" : "Show all",
          () => {
            showAllSteps = !showAllSteps;
            renderStepList(model, steps, included, truncated);
            if (selection) {
              const current = buttons.get(selection.active.id);
              current?.setAttribute("aria-current", "true");
              current?.scrollIntoView({ block: "nearest" });
            }
          },
          "step-toggle",
        ),
      );
    }
    if (truncated) summary.append(el("div", "gap", "Showing first 320 steps"));
    buttons.clear();
    list.replaceChildren();
    let previous = "";
    for (const step of shown) {
      if (previous !== step.symbol) {
        const owner = model.files.get(moduleOf(step.symbol));
        const heading = el("div", "function-heading", name(model, step.symbol));
        if (owner) heading.append(el("small", "", basename(owner.path)));
        list.append(heading);
        previous = step.symbol;
      }
      const item = row(step, () => choose([step]));
      list.append(item);
      buttons.set(step.id, item);
    }
  }

  function display(model: Graph, value: FunctionTrace, criterion?: string) {
    result = value;
    playback.hidden = toggle.hidden = value.direction !== "forward" || value.slice !== null;
    const included = value.slice && new Set(value.slice);
    const steps = included ? value.steps.filter((s) => included.has(s.id)) : value.steps;
    const active = steps.find((s) => s.id === criterion) ?? steps[0];
    if (!active) throw new Error("No trace steps found.");
    selection = { model, active, steps, choose };
    get("entry").textContent = name(model, value.entry);
    get("slice").textContent = included ? "Show full trace" : "Focus inputs";
    renderStepList(model, steps, !!included, value.truncated);
    choose([active]);
    tab("logic");
    buttons.get(active.id)?.focus({ preventScroll: true });
  }

  async function start(model: Graph, query: TraceQuery) {
    request?.abort();
    clearAnalysis();
    const controller = new AbortController();
    request = controller;
    if (flow.hidden)
      focus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    flow.hidden = proof.hidden = tabs.hidden = false;
    get("trace").setAttribute("aria-pressed", "true");
    tab("logic");
    if (direction instanceof HTMLSelectElement) direction.value = query.direction;
    get("entry").textContent = name(model, query.entry);
    direction.setAttribute("disabled", "");
    summary.textContent = "Tracing…";
    source.clear();
    list.replaceChildren();
    selection = undefined;
    result = undefined;
    highlight(undefined);
    get("trace-actions").hidden = true;
    try {
      const value = await trace(model, query, controller.signal);
      if (controller.signal.aborted) return;
      direction.removeAttribute("disabled");
      get("trace-actions").hidden = false;
      display(model, value, query.criterion);
    } catch (error) {
      if (controller.signal.aborted) return;
      summary.textContent = error instanceof Error ? error.message : "Trace unavailable.";
      list.append(button("Retry", () => start(model, query), "link"));
    }
  }
  direction.onchange = () => {
    if (!(direction instanceof HTMLSelectElement) || !selection || !result) return;
    const value = direction.value;
    if (value === "forward" || value === "reverse" || value === "both")
      void start(selection.model, { entry: result.entry, direction: value });
  };
  get("pivot").onclick = () => {
    if (!selection) return;
    const { active, model } = selection;
    const entry = active.kind === "call" ? active.target : active.symbol;
    void start(model, { entry, direction: "forward" });
  };
  get("slice").onclick = () => {
    if (!selection || !result) return;
    const { model, active } = selection;
    if (result.slice) display(model, { ...result, slice: null }, active.id);
    else
      void start(model, { entry: result.entry, direction: result.direction, criterion: active.id });
  };
  function inspect(file: string, symbol?: string) {
    if (!selection) return;
    choose(
      selection.steps.filter((step) =>
        symbol ? step.symbol === symbol : moduleOf(step.symbol) === file,
      ),
    );
  }
  return {
    close,
    start,
    inspect,
    active: () => !flow.hidden,
    current: () =>
      result
        ? {
            entry: result.entry,
            direction: result.direction,
            ...(result.slice && selection ? { criterion: selection.active.id } : {}),
          }
        : undefined,
  };
}
