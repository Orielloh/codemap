import type { Step } from "@codemap/air";
import { source } from "./data.js";
import { button, el, get } from "./dom.js";
import { basename, type Graph } from "./graph.js";
import { moduleOf, type TraceSelection } from "./trace-map.js";

export function sourceSegments(steps: readonly Step[], start: number, end: number) {
  const cuts = new Set([start, end]);
  const nearby = steps.filter((s) => s.range.end > start && s.range.start < end);
  for (const { range } of nearby) {
    cuts.add(Math.max(start, range.start));
    cuts.add(Math.min(end, range.end));
  }
  const points = [...cuts].sort((a, b) => a - b);
  return points.slice(1).map((to, i) => {
    const from = points[i] ?? start;
    return { from, to, matches: nearby.filter((s) => s.range.start <= from && s.range.end >= to) };
  });
}

export function traceSource() {
  let pending: AbortController | undefined;
  let cached: { model: Graph; file: string; text: string } | undefined;
  const panel = get("proof");
  function clear() {
    pending?.abort();
    cached = undefined;
    panel.replaceChildren();
  }
  async function show({ model, steps, active, choose }: TraceSelection) {
    pending?.abort();
    const file = model.files.get(moduleOf(active.symbol));
    if (!file) return;
    const controller = new AbortController();
    pending = controller;
    const header = el("div", "bar");
    header.append(el("strong", "", "Source"), el("small", "", model.index.revision.slice(7, 15)));
    const info = el("div", "location");
    info.append(el("strong", "", basename(file.path)), el("p", "path", file.path));
    const code = el("pre", "source-code", "Loading source…");
    panel.replaceChildren(header, info, code);
    try {
      const text =
        cached?.model === model && cached.file === file.id
          ? cached.text
          : await source(file.id, model.index.revision, controller.signal);
      if (controller.signal.aborted) return;
      if (text.length !== file.length) throw new Error("Source and index disagree.");
      cached = { model, file: file.id, text };
      const { start, end } = active.range;
      const lines = text.slice(0, start).split(/\r\n|[\r\n\u2028\u2029]/);
      const column = (lines.at(-1)?.length ?? 0) + 1;
      info.append(
        el("div", "coordinate", `${active.kind} · Line ${lines.length}, column ${column}`),
      );
      const from = Math.max(0, start - 1200);
      const to = Math.min(text.length, start + 4800, end + 1200);
      const local = steps.filter((s) => moduleOf(s.symbol) === file.id);
      code.replaceChildren(from ? "…" : "");
      for (const part of sourceSegments(local, from, to)) {
        const snippet = text.slice(part.from, part.to);
        if (!part.matches.length) {
          code.append(snippet);
          continue;
        }
        const selected = part.matches.includes(active);
        const hit = button(
          "",
          () => choose(part.matches),
          selected ? "selected-code" : "related-code",
        );
        hit.textContent = snippet;
        hit.title = part.matches.map((s) => s.kind + " · " + s.label).join("\n");
        code.append(hit);
      }
      if (to < text.length) code.append("…");
      const mark = code.querySelector(".selected-code");
      if (mark)
        code.scrollTop = mark.getBoundingClientRect().top - code.getBoundingClientRect().top - 90;
      const controls = el("div", "source-links");
      for (const guard of active.guards) {
        const parent = steps.find((s) => s.id === guard.decision);
        if (parent)
          controls.append(
            button(`${guard.branch} · ${parent.label}`, () => choose([parent]), "link", "trace"),
          );
      }
      const inputs = steps.filter((s) => active.inputs.includes(s.id));
      if (inputs.length)
        controls.append(
          button(`Direct inputs · ${inputs.length}`, () => choose(inputs), "link", "back"),
        );
      if (active.kind === "call") {
        const callee = steps.find((s) => s.kind === "entry" && s.symbol === active.target);
        if (callee)
          controls.append(button("Go to definition", () => choose([callee]), "link", "arrow"));
      }
      if (active.kind === "decision") {
        const branches = new Map<string, Step[]>();
        for (const s of steps) {
          const guard = s.guards.find((g) => g.decision === active.id);
          if (!guard) continue;
          const members = branches.get(guard.branch) ?? [];
          members.push(s);
          branches.set(guard.branch, members);
        }
        for (const [name, members] of branches)
          controls.append(
            button(
              `${name} · ${members.length} operations`,
              () => choose(members),
              "link",
              "trace",
            ),
          );
      }
      if (active.kind === "unresolved" || active.kind === "boundary")
        controls.append(
          el(
            "p",
            "gap",
            active.kind === "boundary"
              ? "Nested implementation. Invocation is not established."
              : "Dynamic or unsupported target. Dispatch is unknown.",
          ),
        );
      panel.append(controls);
    } catch (error) {
      if (!controller.signal.aborted)
        code.textContent = error instanceof Error ? error.message : "Source unavailable.";
    }
  }
  return { clear, show };
}
