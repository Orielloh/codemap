import {
  cpuCostUsd,
  type ExecutionCase,
  type FunctionTrace,
  failureImpact,
  type timeline,
} from "@codemap/air";
import { button, el } from "./dom.js";
import type { Graph } from "./graph.js";

export const ms = (us: number) => `${(us / 1000).toFixed(3)} ms`;

function cost(item: ExecutionCase, coveredUs: number) {
  const box = el("div", "run-price");
  const label = el("label", "", "USD per CPU hour");
  const rate = el("input");
  rate.type = "number";
  rate.min = "0";
  rate.step = "any";
  rate.placeholder = "Enter a rate";
  const price = el("output");
  rate.oninput = () => {
    price.textContent =
      rate.value && rate.validity.valid
        ? `Estimated CPU charge · $${cpuCostUsd(item.cpuUs, rate.valueAsNumber).toPrecision(4)}`
        : "Enter a nonnegative rate.";
  };
  label.append(rate);
  box.append(
    el("strong", "", `${item.cpuUs} µs process CPU`),
    label,
    price,
    el(
      "p",
      "",
      `${ms(coveredUs)} within completed calls, counting overlaps once. CPU includes the test process and probe overhead. A zero sample can reflect timer resolution.`,
    ),
    el(
      "p",
      "",
      "Longest completed calls by inclusive wall time. No provider or token charges captured.",
    ),
  );
  return box;
}

export function executionRows(
  host: HTMLElement,
  model: Graph,
  trace: FunctionTrace,
  item: ExecutionCase,
  analysis: ReturnType<typeof timeline>,
  view: string,
  select: (i: number) => void,
) {
  host.replaceChildren();
  const name = (id: string) => model.symbols.get(id)?.symbol.name ?? id;
  const { events } = item;
  const spans = new Map(analysis.spans.map((s) => [s.frame, s]));
  const header = el("div");
  const list = el("div");
  host.append(header, list);
  let indices = events.map((_, i) => i);
  if (view === "Cost") {
    header.append(cost(item, analysis.summary.coveredUs));
    indices = analysis.spans
      .filter((s) => s.durationUs !== null)
      .sort((a, b) => (b.durationUs ?? 0) - (a.durationUs ?? 0))
      .map((s) => s.frame);
  }
  if (view === "Timing") indices = analysis.spans.map((s) => s.frame);
  if (view === "State") {
    header.append(
      el(
        "p",
        "",
        "Binding and write sites in order. Arrows link previous observations of a declaration. Values are private.",
      ),
    );
    indices = [...analysis.state.keys()];
  }
  if (view === "Failures") {
    indices = indices.filter((i) => ["throw", "catch", "fail"].includes(events[i]?.kind ?? ""));
    header.append(
      el(
        "p",
        "",
        "Matching IDs indicate the same error object. Primitive errors cannot be correlated.",
      ),
    );
  }
  if (!indices.length) header.append(el("p", "", "No matching observations."));
  const pageSize = 48;
  const paging = el("div", "run-paging");
  let page = 0;
  const previous = button("Back", () => render(page - 1), "link");
  const next = button("More", () => render(page + 1), "link");
  const range = el("span");
  paging.append(previous, range, next);
  if (indices.length > pageSize) host.append(paging);
  let active = -1;
  const buttons = new Map<number, HTMLElement>();
  function render(target: number) {
    page = target;
    previous.disabled = !page;
    next.disabled = (page + 1) * pageSize >= indices.length;
    range.textContent = `${page + 1} of ${Math.ceil(indices.length / pageSize)}`;
    buttons.clear();
    list.replaceChildren();
    for (const i of indices.slice(page * pageSize, (page + 1) * pageSize)) {
      const event = events[i];
      if (!event) continue;
      const step = trace.steps[event.step];
      const span = spans.get(event.frame);
      if (!step || !span) continue;
      const timing = view === "Timing" || view === "Cost";
      const row = button(timing ? name(step.symbol) : step.label, () => select(i), "run-item");
      const time = timing
        ? span.durationUs === null
          ? "Open"
          : ms(span.durationUs)
        : ms(event.atUs);
      const title = el("span", "run-line");
      const kind = timing ? span.outcome : event.kind;
      title.append(el("b", "", `#${i + 1} · ${kind}`), el("span", "", time));
      row.prepend(title);
      row.dataset["kind"] = kind;
      const detail = [`${name(step.symbol)} · call #${event.frame + 1}`];
      if (timing) {
        const track = el("div", "run-track"),
          bar = el("div");
        const total = Math.max(1, item.elapsedUs);
        bar.style.left = `${(100 * span.startUs) / total}%`;
        bar.style.width = `${(100 * (span.durationUs ?? Math.max(0, total - span.startUs))) / total}%`;
        track.append(bar);
        row.append(track);
        detail[0] = `+${ms(span.startUs)} · ${span.parent === null ? "root" : `parent #${span.parent + 1}`}`;
      }
      const wait = analysis.waits.get(i);
      if (wait !== undefined) detail.push(`await ${ms(wait)}`);
      if (step.kind === "write" || step.kind === "bind") {
        const last = analysis.state.get(i);
        detail.push(step.storage?.scope ?? "unresolved storage");
        if (last != null) detail.push(`← #${last + 1}`);
      }
      if ("fault" in event) {
        detail.push(event.fault === null ? "unlinked" : `error ${event.fault}`);
        const path = event.fault === null ? undefined : analysis.failures.get(event.fault);
        if (view === "Failures" && path?.[0] === i) {
          const impact = failureImpact(trace, item, path);
          list.append(
            el(
              "p",
              "run-impact",
              `Error ${event.fault} · Failed calls in ${impact.escaped.map(name).join(", ") || "none recorded"}. Potential callers in trace · ${impact.possible.map(name).join(", ") || "none identified"}.`,
            ),
          );
        }
      }
      row.append(el("small", "", detail.join(" · ")));
      row.setAttribute("aria-current", String(active === i));
      list.append(row);
      buttons.set(i, row);
    }
  }
  render(0);
  return (i: number) => {
    buttons.get(active)?.setAttribute("aria-current", "false");
    const event = events[i];
    active = (view === "Timing" || view === "Cost") && event ? event.frame : i;
    const position = indices.indexOf(active);
    if (position < 0) return;
    const target = Math.floor(position / pageSize);
    if (target !== page) render(target);
    const row = buttons.get(active);
    row?.setAttribute("aria-current", "true");
    if (row && view !== "Cost") row.scrollIntoView({ block: "nearest" });
  };
}
