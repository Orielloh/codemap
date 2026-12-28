import { button, el, get, skeletonRows } from "./dom.js";
import type { FlowDirection, Graph } from "./graph.js";
import { type GuardrailOverlay, guardrailsView } from "./guardrails-view.js";
import {
  categories,
  type HealthModel,
  healthModel,
  labels,
  loadDiagnostics,
  type Review,
} from "./health-model.js";
import type { inspector } from "./inspector.js";

type Inspector = ReturnType<typeof inspector>;

function filters(model: HealthModel, change: (results: Review[]) => void) {
  const container = get("health-filters");
  const fields = el("div", "health-fields");
  const extra = el("div", "health-extra");
  extra.hidden = true;
  const matchers: ((review: Review) => boolean)[] = [];
  function field(
    label: string,
    values: Iterable<string>,
    match: (r: Review, v: string) => boolean,
  ) {
    const select = el("select");
    select.setAttribute("aria-label", label);
    select.append(new Option(label, ""));
    for (const value of new Set(values)) select.append(new Option(value, value));
    matchers.push((r) => !select.value || match(r, select.value));
    select.onchange = () => change(model.results.filter((r) => matchers.every((test) => test(r))));
    return select;
  }
  const attributes = ["category", "severity", "confidence", "evidence"] as const;
  const prompts = ["All categories", "All severities", "All confidence levels", "All evidence"];
  let severitySelect: HTMLSelectElement | undefined;
  const hasActionable = model.results.some((r) => r.rule.severity !== "Information");
  for (const [i, key] of attributes.entries()) {
    if (key === "severity") {
      const select = el("select");
      select.setAttribute("aria-label", prompts[i] ?? key);
      select.append(new Option("Actionable only", "actionable"));
      select.append(new Option("All severities", ""));
      for (const value of new Set(model.results.map((r) => r.rule.severity)))
        select.append(new Option(value, value));
      select.value = hasActionable ? "actionable" : "";
      matchers.push((r) =>
        select.value === "actionable"
          ? r.rule.severity !== "Information"
          : !select.value || r.rule.severity === select.value,
      );
      select.onchange = () =>
        change(model.results.filter((r) => matchers.every((test) => test(r))));
      severitySelect = select;
      extra.append(select);
      continue;
    }
    const select = field(
      prompts[i] ?? key,
      i === 0 ? categories : model.results.map((r) => r.rule[key]),
      (r, value) => r.rule[key] === value,
    );
    (i === 0 ? fields : extra).append(select);
  }
  const toggle = button(
    "Filters",
    () => {
      extra.hidden = !extra.hidden;
      toggle.setAttribute("aria-expanded", String(!extra.hidden));
    },
    "",
    "filter",
  );
  toggle.setAttribute("aria-expanded", "false");
  fields.append(toggle);
  extra.append(
    field("All regions", model.graph.groups.keys(), (r, v) => r.regions.has(v)),
    field("All workflows", model.workflows.keys(), (r, v) => r.names.has(v)),
  );
  container.replaceChildren(fields, extra);
  return severitySelect?.value === "actionable"
    ? model.results.filter((r) => r.rule.severity !== "Information")
    : model.results;
}

function traceButtons(model: HealthModel, names: Iterable<string>, begin: (id: string) => void) {
  const buttons = [];
  for (const name of names) {
    const entry = model.workflows.get(name)?.entry;
    if (entry) buttons.push(button(`Trace · ${name}`, () => begin(entry), "link", "trace"));
  }
  return buttons;
}

function evidence(
  model: HealthModel,
  review: Review,
  panel: Inspector,
  back: () => void,
  begin: (id: string) => void,
) {
  const { graph } = model;
  const { finding, rule } = review;
  panel.start(finding.title, `${rule.severity} · ${labels[finding.rule]}`);
  const body = get("details");
  body.append(el("p", "description", finding.detail));
  body.append(...traceButtons(model, review.names, begin));
  panel.section("Functions", finding.symbols, (id) => {
    const symbol = graph.symbols.get(id);
    if (!symbol) throw new Error("Missing diagnostic symbol");
    return button(
      `${symbol.symbol.name} · ${symbol.file.path}`,
      () => panel.inspect(graph, symbol.file, id, back),
      "link",
      "code",
    );
  });
  panel.section("Imports", finding.links, (id) => {
    const link = graph.declarations.get(id);
    if (!link) throw new Error("Missing diagnostic declaration");
    const { from, to, declaration } = link;
    const label = `${from.path} → ${to?.path ?? declaration.specifier}`;
    return button(label, () => panel.code(graph, from, declaration.range, back), "link", "arrow");
  });
  const components =
    rule.category === "Cohesion"
      ? model.report.regions.find((r) => r.directory === finding.title)?.components
      : undefined;
  const sets = new Map<string, number>();
  components?.forEach((part, i) => {
    for (const id of part) sets.set(id, i + 1);
  });
  panel.section("Files", finding.modules, (id) => {
    const file = graph.files.get(id);
    if (!file) throw new Error("Missing diagnostic module");
    const prefix = sets.has(id) ? `Group ${sets.get(id)} · ` : "";
    return button(
      prefix + file.path,
      () => panel.code(graph, file, undefined, back),
      "link",
      "code",
    );
  });
  const guidance = el("details", "health-guidance");
  guidance.append(
    el("summary", "", "Why this matters & how to verify"),
    el("p", "", rule.caveat),
    el("p", "", rule.action),
    el("p", "", rule.verify),
  );
  body.append(guidance);
}

export function healthPanel(
  panel: Inspector,
  begin: (id: string) => void,
  highlight: (review: Review | undefined) => void,
  onGuardrailOverlay?: (overlay: GuardrailOverlay | undefined) => void,
  currentFlow: () => FlowDirection = () => "provides",
) {
  const pane = get("diagnostics"),
    summary = get("health-summary"),
    list = get("findings"),
    filtersEl = get("health-filters"),
    guardrailsEl = get("health-guardrails"),
    issuesTabBtn = get("health-tab-issues"),
    guardrailsTabBtn = get("health-tab-guardrails"),
    toggle = get("health");
  const results = get("health-results");
  let request: AbortController | undefined;
  let model: HealthModel | undefined;
  let tab: "issues" | "guardrails" = "issues";
  const guardrails = guardrailsView(guardrailsEl, {
    onOverlay(overlay) {
      onGuardrailOverlay?.(overlay);
    },
    currentFlow,
  });
  const active = () => !pane.hidden;
  function setTab(next: "issues" | "guardrails") {
    tab = next;
    const isIssues = tab === "issues";
    issuesTabBtn.setAttribute("aria-pressed", String(isIssues));
    guardrailsTabBtn.setAttribute("aria-pressed", String(!isIssues));
    filtersEl.hidden = !isIssues;
    summary.hidden = !isIssues;
    list.hidden = !isIssues;
    guardrailsEl.hidden = isIssues;
    if (isIssues) {
      guardrails.clearOverlay();
    } else {
      panel.close();
      highlight(undefined);
      clearSelection();
      if (model) guardrails.render();
    }
  }
  issuesTabBtn.onclick = () => setTab("issues");
  guardrailsTabBtn.onclick = () => setTab("guardrails");
  function mapMode(show: boolean) {
    pane.classList.toggle("map-open", show);
    results.hidden = !show;
  }
  let savedScrollTop = 0;
  function close() {
    if (!active()) return;
    request?.abort();
    savedScrollTop = list.scrollTop;
    pane.hidden = true;
    mapMode(false);
    panel.close();
    highlight(undefined);
    guardrails.clearOverlay();
    toggle.setAttribute("aria-pressed", "false");
    toggle.focus({ preventScroll: true });
  }
  function clearSelection() {
    list.querySelector("[aria-current]")?.removeAttribute("aria-current");
  }
  function display(data: HealthModel, items: Review[]) {
    panel.close();
    highlight(undefined);
    list.replaceChildren();
    list.scrollTop = 0;
    const count = items.filter((i) => i.rule.severity === "Required").length;
    const reviewCount = items.filter((i) => i.rule.severity === "Review").length;
    summary.textContent =
      items.length === data.results.length
        ? `${items.length} total · ${count} required · ${reviewCount} to review`
        : `${items.length} shown (of ${data.results.length}) · ${count} required · ${reviewCount} to review`;
    if (!items.length) list.append(el("p", "", "No issues match these filters."));
    let shown = 0;
    const more = button("Show more", append, "link");
    function append() {
      more.remove();
      for (const review of items.slice(shown, shown + 40)) {
        const { finding, rule } = review;
        const item = button("", openFinding, "finding");
        function openFinding() {
          clearSelection();
          item.setAttribute("aria-current", "true");
          highlight(review);
          evidence(data, review, panel, openFinding, begin);
        }
        item.dataset["severity"] = rule.severity;
        item.title = finding.title;
        item.replaceChildren(
          el("small", "", `${rule.category} · ${labels[finding.rule]}`),
          el("strong", "", finding.title),
          el("span", "", finding.detail),
        );
        list.append(item);
      }
      shown += 40;
      if (shown < items.length) list.append(more);
    }
    append();
  }
  async function open(
    graph: Graph,
    opts?: {
      readonly tab?: "issues" | "guardrails";
      readonly prefill?: { readonly from: string; readonly to: string };
    },
  ) {
    const sameGraph = model?.graph === graph;
    request?.abort();
    pane.hidden = false;
    toggle.setAttribute("aria-pressed", "true");
    get("exit-health").focus();

    // Instant IDE-style restore when returning to Health on the same graph/revision!
    if (sameGraph && model && !opts?.prefill) {
      setTab(opts?.tab ?? tab);
      list.scrollTop = savedScrollTop;
      return;
    }

    const controller = new AbortController();
    request = controller;
    setTab(opts?.tab ?? (sameGraph ? tab : "issues"));
    if (opts?.prefill) {
      guardrails.load(graph, [], false);
      guardrails.prefill(opts.prefill.from, opts.prefill.to);
    }
    summary.textContent = "Analyzing the current revision…";
    list.replaceChildren(skeletonRows(6));
    try {
      const report = await loadDiagnostics(graph, controller.signal);
      if (controller.signal.aborted) return;
      const data = healthModel(graph, report);
      model = data;
      const initial = filters(data, (items) => display(data, items));
      display(data, initial);
      guardrails.load(
        graph,
        report.boundaries.map(({ from, to, level, reason }) => ({ from, to, level, reason })),
      );
      if (opts?.prefill) {
        setTab("guardrails");
        guardrails.prefill(opts.prefill.from, opts.prefill.to);
      } else if (tab === "issues") {
        guardrails.clearOverlay();
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      summary.textContent = error instanceof Error ? error.message : "Diagnostics unavailable.";
      list.replaceChildren(button("Retry", () => open(graph, opts), "link"));
    }
  }
  get("exit-health").onclick = close;
  get("health-map").onclick = () => {
    panel.close();
    mapMode(true);
  };
  results.onclick = () => {
    mapMode(false);
    get("exit-health").focus();
  };
  function inspect(id: string, symbol?: string) {
    const data = model;
    const item = data?.peers.get(id);
    if (!data || !item) return;
    clearSelection();
    highlight(item);
    const file = data.graph.files.get(id);
    if (symbol && file) {
      panel.inspect(data.graph, file, symbol);
      const names = data.contributions.get(symbol) ?? [];
      get("details").append(...traceButtons(data, names, begin));
      return;
    }
    const show = () => {
      evidence(data, item, panel, show, begin);
    };
    show();
  }
  return {
    active,
    open,
    close,
    inspect,
    refreshGuardrails() {
      if (active() && tab === "guardrails") guardrails.refreshOverlay();
    },
  };
}
