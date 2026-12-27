import {
  compareExecutions,
  type Execution,
  type ExecutionCase,
  type FunctionTrace,
  readExecution,
  type Step,
  timeline,
} from "@codemap/air";
import { evaluationGuide } from "./coverage.js";
import { button, el } from "./dom.js";
import type { Graph } from "./graph.js";
import { executionRows, ms } from "./runtime-rows.js";
import type { RuntimeOverlay } from "./trace-map.js";

export function runtimePanel(
  host: HTMLElement,
  model: Graph,
  trace: FunctionTrace,
  select: (step: Step, open: boolean, overlay?: RuntimeOverlay) => void,
) {
  const notice = el(
    "p",
    "runtime-note",
    "Open a runtime JSON report to replay calls, timing, and failures on the map.",
  );
  notice.setAttribute("role", "status");
  const file = el("input");
  file.type = "file";
  file.accept = ".json";
  file.hidden = true;
  const load = button("Open runtime JSON", () => file.click(), "link", "folder");
  const guide = evaluationGuide(model, trace, true);
  const body = el("div", "runtime-body");
  host.replaceChildren(load, file, notice, guide, body);
  let timer: number | undefined;
  let current: ReturnType<typeof player> | undefined;
  function pause() {
    window.clearInterval(timer);
    timer = undefined;
    if (current) current.play.textContent = "Play";
  }
  function display(report: Execution) {
    const active = el("select"),
      other = el("select");
    active.setAttribute("aria-label", "Recorded test");
    other.setAttribute("aria-label", "Compare with");
    other.append(new Option("Compare cases", ""));
    for (const [i, item] of report.cases.entries()) {
      const label = `#${i + 1} · ${item.status} · L${item.line}`;
      active.append(new Option(label, String(i)));
      other.append(new Option(label, String(i)));
    }
    const choices = el("div", "run-choices");
    choices.append(active, other);
    const panel = el("div", "run-case");
    body.replaceChildren(choices, panel);
    function change() {
      pause();
      const item = report.cases[Number(active.value)];
      if (!item) return;
      if (other.value === active.value) other.value = "";
      for (const option of other.options) option.disabled = option.value === active.value;
      panel.replaceChildren();
      current = player(panel, item, other.value ? report.cases[Number(other.value)] : undefined);
      current.sync();
    }
    active.onchange = other.onchange = change;
    change();
  }
  function player(panel: HTMLElement, item: ExecutionCase, other?: ExecutionCase) {
    const analysis = timeline(trace, item);
    const { summary } = analysis;
    const events = item.events;
    let position = 0;
    const info = el("div", "run-metrics");
    info.append(
      el("strong", "", ms(item.elapsedUs) + " wall"),
      el("span", "", ms(item.cpuUs) + " CPU"),
      el(
        "span",
        "",
        `${summary.invocations} ${summary.invocations === 1 ? "call" : "calls"} · max ${summary.peakSiblings} concurrent · ${summary.failedInvocations} failed`,
      ),
    );
    panel.append(info);
    if (item.dropped || summary.pending || trace.truncated)
      panel.append(
        el(
          "p",
          "gap",
          `Partial · ${item.dropped} events dropped · ${summary.pending} open calls${trace.truncated ? " · static limit" : ""}`,
        ),
      );
    if (other) {
      const comparison = compareExecutions(item, other);
      const i = comparison.divergence;
      const note = el(
        "div",
        "run-compare",
        `Δ wall ${ms(comparison.elapsedDeltaUs)} · CPU ${ms(comparison.cpuDeltaUs)}`,
      );
      if (i === null)
        note.append(
          el(
            "div",
            "",
            comparison.partial ? "Matching recorded prefix" : "Same observed event sequence",
          ),
        );
      else {
        const text = `First difference · #${i + 1} · ${events[i]?.kind ?? "end"} / ${other.events[i]?.kind ?? "end"}`;
        note.append(
          button(
            text,
            () => {
              pause();
              view.value = "Events";
              focusRow = refresh();
              move(Math.min(i, events.length - 1));
            },
            "link",
          ),
        );
      }
      panel.append(note);
    }
    const controls = el("div", "run-controls");
    const back = button(
      "Previous event",
      () => {
        pause();
        move(position - 1);
      },
      "",
      "back",
    );
    const next = button(
      "Next event",
      () => {
        pause();
        move(position + 1);
      },
      "",
      "arrow",
    );
    const play = button("Play", () => {
      if (timer !== undefined) {
        pause();
        return;
      }
      if (position === events.length - 1) move(0);
      play.textContent = "Pause";
      timer = window.setInterval(() => {
        if (document.hidden || position >= events.length - 1) {
          pause();
          return;
        }
        move(position + 1);
      }, 550);
    });
    for (const control of [back, next]) {
      control.setAttribute("aria-label", control.title);
      control.querySelector("span")?.remove();
    }
    const slider = el("input");
    slider.type = "range";
    slider.setAttribute("aria-label", "Event position");
    slider.min = "0";
    slider.max = String(Math.max(0, events.length - 1));
    slider.oninput = () => {
      pause();
      move(Number(slider.value));
    };
    const view = el("select");
    view.setAttribute("aria-label", "Runtime view");
    for (const mode of ["Events", "Timing", "State", "Failures", "Cost"])
      view.append(new Option(mode, mode));
    const cursor = el("div", "run-cursor");
    controls.append(back, play, next, view);
    const rows = el("div", "run-list");
    panel.append(controls, slider, cursor, rows);
    function refresh() {
      return executionRows(rows, model, trace, item, analysis, view.value, (i) => {
        pause();
        move(i, true);
      });
    }
    let focusRow = refresh();
    view.onchange = () => {
      pause();
      focusRow = refresh();
      focusRow(position);
    };
    const failedSymbols = new Set<string>();
    for (const event of events) {
      if (event.kind === "fail" || event.kind === "throw") {
        const failedStep = trace.steps[event.step];
        if (failedStep) failedSymbols.add(failedStep.symbol);
      }
    }
    function move(i: number, open = false, notify = true) {
      const event = events[i];
      if (!event) return;
      const step = trace.steps[event.step];
      if (!step) return;
      position = i;
      slider.value = String(i);
      back.disabled = i === 0;
      next.disabled = i === events.length - 1;
      cursor.textContent = `${i + 1} / ${events.length} · ${ms(event.atUs)} · ${event.kind}`;
      focusRow(i);
      if (notify && !host.hidden && panel.isConnected)
        select(step, open, { spans: analysis.spans, activeFrame: event.frame, failedSymbols });
      if (next.disabled) pause();
    }
    if (!events.length) {
      controls.hidden = slider.hidden = true;
      cursor.textContent = "No events captured for this test.";
    } else if (!events.some((event) => event.step === 0))
      info.append(el("div", "gap", "Entry not observed. Participant events only."));
    return {
      play,
      sync: () => move(position),
      follow(step: Step) {
        pause();
        const i = events.findIndex((e) => trace.steps[e.step] === step);
        if (i >= 0) move(i, false, false);
        else cursor.textContent = "No recorded event at this static site.";
      },
    };
  }
  file.onchange = async () => {
    const selected = file.files?.[0];
    if (!selected) return;
    pause();
    current = undefined;
    body.replaceChildren();
    notice.textContent = "Validating runtime evidence…";
    load.disabled = true;
    try {
      if (selected.size > 1024 * 1024) throw new Error("Report exceeds 1 MiB.");
      const report = readExecution(JSON.parse(await selected.text()), model.index, trace);
      if (!host.contains(body)) return;
      guide.open = false;
      notice.textContent = `${report.suite} · ${report.node} · ${report.recordedAt.slice(0, 10)} · Observed playback`;
      display(report);
    } catch (error) {
      notice.textContent =
        error instanceof SyntaxError
          ? "Invalid runtime JSON."
          : error instanceof Error
            ? error.message
            : "Cannot open this report.";
    } finally {
      load.disabled = false;
      file.value = "";
    }
  };
  return { pause, follow: (step: Step) => current?.follow(step), sync: () => current?.sync() };
}
