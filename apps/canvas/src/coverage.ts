import {
  coverageFor,
  type Evaluation,
  evaluationPlan,
  evaluationPrompt,
  type FunctionTrace,
  readEvaluation,
  type Step,
} from "@codemap/air";
import { button, downloadJson, el } from "./dom.js";
import type { Graph } from "./graph.js";
import { testLeads } from "./test-leads.js";

export function evaluationGuide(model: Graph, trace: FunctionTrace, runtime = false) {
  const { entry } = trace;
  const details = el("details");
  const { direct, related, other } = testLeads(
    model.index.modules,
    entry,
    new Set(trace.steps.map((step) => step.symbol)),
  );
  details.append(
    el("summary", "", `Run locally · ${direct.length} direct · ${related.length} related`),
  );
  if (!direct.length && !related.length && !other.length) {
    details.append(
      el(
        "p",
        "",
        "No indexed .test.ts or .spec.ts suite. Add a trusted node:test suite to measure this functionality.",
      ),
    );
    return details;
  }
  const suite = el("select");
  suite.setAttribute("aria-label", "Evaluation suite");
  function group(label: string, paths: string[]) {
    if (!paths.length) return;
    const options = el("optgroup");
    options.label = label;
    for (const path of paths) options.append(new Option(path, path));
    suite.append(options);
  }
  group("References entry", direct);
  group("References a participant", related);
  group("Other indexed suites", other);
  const command = el("pre");
  function show() {
    const { repository, config } = model.index;
    const args = [repository, entry, suite.value, config];
    command.textContent = args.every((arg) => /^[\w@./:# -]+$/.test(arg))
      ? `node apps/cli/dist/evaluate.js ${runtime ? "--runtime " : ""}${args.map((arg) => JSON.stringify(arg)).join(" ")}`
      : "Pass the repository, entry ID, suite and configuration as separate arguments to evaluate.js.";
  }
  suite.onchange = show;
  show();
  details.append(
    el("p", "", "Direct source references appear first. They do not establish execution."),
    suite,
    command,
    el(
      "p",
      "",
      "Use CodeMap’s absolute CLI path for another checkout. Inspect the code and review output. Only for trusted suites, repeat with --approve DIGEST and save the JSON output.",
    ),
  );
  return details;
}

export function coveragePanel(
  host: HTMLElement,
  model: Graph,
  trace: FunctionTrace,
  choose: (step: Step) => void,
) {
  const plan = evaluationPlan(trace);
  let report: Evaluation | undefined;
  const metrics = el("div", "coverage-metrics");
  const notice = el("div", "coverage-note");
  notice.setAttribute("role", "status");
  const controls = el("div", "coverage-tools");
  const picker = el("input");
  picker.type = "file";
  picker.accept = ".json";
  picker.hidden = true;
  const load = button("Load report", () => picker.click(), "link", "folder");
  const filter = el("select");
  filter.setAttribute("aria-label", "Coverage filter");
  for (const name of ["All paths", "Gaps", "Observed", "Unknown"])
    filter.append(new Option(name, name));
  const cases = el("select");
  cases.setAttribute("aria-label", "Test case");
  const rows = el("div");
  let active = "";
  const items = new Map<HTMLButtonElement, string>();
  function select(id: string) {
    active = id;
    for (const [item, key] of items) item.setAttribute("aria-current", String(id === key));
  }

  function selectedCase() {
    return cases.value === "" ? undefined : Number(cases.value);
  }
  const exportPlan = button(
    "Export gaps",
    () => {
      const { repository, revision, analyzer, entry, truncated } = trace;
      const selected = selectedCase();
      const { gaps } = coverageFor(plan, report?.cases ?? [], selected);
      downloadJson("codemap-evaluation-plan.json", {
        schemaVersion: 1,
        scope: "proposed-evaluations",
        repository,
        revision,
        analyzer,
        entry,
        truncated,
        suite: report?.suite,
        caseRange: selected === undefined ? undefined : report?.cases[selected]?.range,
        evidence: report ? "unauthenticated import" : "static only",
        gaps,
      });
    },
    "link",
    "save",
  );
  controls.append(load, exportPlan, picker);
  host.replaceChildren(
    metrics,
    notice,
    controls,
    evaluationGuide(model, trace),
    cases,
    filter,
    rows,
  );

  function render() {
    items.clear();
    rows.replaceChildren();
    const { byTarget, observed, missing, entryCases, gaps, unchecked } = coverageFor(
      plan,
      report?.cases ?? [],
      selectedCase(),
    );
    const count = report
      ? `${observed} / ${plan.targets.length} observed`
      : "No execution evidence";
    metrics.replaceChildren(
      el("strong", "", count),
      el(
        "div",
        "",
        `${missing} ${report ? "unobserved" : "unmeasured"} · ${plan.unknown.length} unknown`,
      ),
    );
    if (plan.truncated)
      metrics.append(el("div", "gap", "Partial trace · additional paths may exist"));
    if (report) {
      const line = el("div", "coverage-bar");
      const span = el("div");
      span.style.width = `${(100 * observed) / plan.targets.length}%`;
      line.append(span);
      metrics.append(
        line,
        el(
          "div",
          "",
          `Entered by ${entryCases.length} of ${selectedCase() === undefined ? report.cases.length : 1} · ${entryCases.length - unchecked.length} with assertions`,
        ),
      );
      if (unchecked.length)
        metrics.append(
          el(
            "div",
            "gap",
            `No supported assertion on test lines ${unchecked.map((i) => report?.cases[i]?.line).join(", ")}. Review custom checks.`,
          ),
        );
    }
    exportPlan.disabled = !gaps.length;
    cases.hidden = !report;
    function row(step: Step, outcome?: string, hits?: number[]) {
      const state = !outcome ? "Unknown" : hits?.length ? "Observed" : "Gaps";
      if (filter.value !== "All paths" && filter.value !== state) return;
      const item = button(step.label, () => choose(step), "coverage-item");
      items.set(item, step.id);
      const title = el(
        "span",
        "coverage-status",
        state === "Gaps" ? (report ? "Unobserved" : "Unmeasured") : state,
      );
      title.dataset["state"] = state;
      const caption = el("div", "coverage-caption");
      caption.append(title, el("span", "", outcome ?? step.kind));
      item.prepend(caption);
      const lines = hits?.map((i) => report?.cases[i]?.line).join(", ");
      const check = evaluationPrompt(step, outcome);
      item.append(el("small", "", lines ? `Passing test lines · ${lines}` : check));
      item.title = `${step.label} · ${check}`;
      rows.append(item);
    }
    for (const [i, { step, outcome }] of plan.targets.entries()) row(step, outcome, byTarget[i]);
    for (const step of plan.unknown) row(step);
    if (!items.size) rows.append(el("p", "", "No paths match this filter."));
    select(active);
  }
  filter.onchange = cases.onchange = render;
  picker.onchange = async () => {
    const file = picker.files?.[0];
    if (!file) return;
    load.disabled = true;
    notice.textContent = "Checking evidence…";
    try {
      if (file.size > 1024 * 1024) throw new Error("Report exceeds 1 MiB.");
      report = readEvaluation(JSON.parse(await file.text()), model.index, trace);
      notice.textContent = `${report.suite} · ${report.cases.length} passed twice · Node ${report.node} · ${report.recordedAt.slice(0, 10)}. Unauthenticated import. Assertions may check other behavior.`;
    } catch (error) {
      report = undefined;
      notice.textContent =
        error instanceof SyntaxError
          ? "Invalid evaluation JSON."
          : error instanceof Error
            ? error.message
            : "Cannot load report.";
    } finally {
      cases.replaceChildren(new Option("All passing tests", ""));
      report?.cases.forEach((item, i) => {
        cases.append(new Option(`Test ${i + 1} · line ${item.line}`, String(i)));
      });
      picker.value = "";
      filter.value = "All paths";
      load.disabled = false;
      render();
    }
  };
  notice.textContent = "Load a local evaluation to compare passing tests with this forward trace.";
  render();
  return { select };
}
