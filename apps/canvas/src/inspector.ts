import type { IndexedModule, SourceRange } from "@codemap/air";
import { source } from "./data.js";
import { button, el, get, icon } from "./dom.js";
import { basename, type Graph, type Link } from "./graph.js";

export function inspector(begin: (id: string) => void, canTrace: (id: string) => boolean) {
  const panel = get("inspector"),
    body = get("details");
  let request: AbortController | undefined;
  let last: Element | null = null;
  let inspected: { file: string; symbol?: string } | undefined;
  function select(file?: string, symbol?: string, group?: string) {
    for (const row of document.querySelectorAll<HTMLElement>("[data-id], [data-key], .selected")) {
      const id = row.dataset["id"];
      const owner = group !== undefined && row.dataset["key"] === group;
      row.classList.toggle("selected", owner || (!!id && (id === file || id === symbol)));
    }
  }
  function close() {
    request?.abort();
    panel.hidden = true;
    inspected = undefined;
    if (last instanceof HTMLElement && last.isConnected) last.focus({ preventScroll: true });
    last = null;
    select();
  }
  get("close").onclick = close;
  function start(name: string, caption: string) {
    request?.abort();
    if (panel.hidden) last = document.activeElement;
    panel.hidden = false;
    body.scrollTop = 0;
    body.replaceChildren(el("h2", "", name), el("p", "path", caption));
    get("close").focus({ preventScroll: true });
  }
  async function code(graph: Graph, file: IndexedModule, range?: SourceRange, back?: () => void) {
    start(basename(file.path), file.path);
    select(file.id, undefined, graph.owners.get(file.id)?.key);
    body.append(
      button(
        back ? "Back to finding" : "Module details",
        back ?? (() => inspect(graph, file)),
        "link",
        "back",
      ),
    );
    const controller = new AbortController();
    request = controller;
    const block = el("pre", "", "Loading source…");
    body.append(block);
    try {
      const text = await source(file.id, graph.index.revision, controller.signal);
      if (controller.signal.aborted) return;
      if (text.length !== file.length) throw new Error("Source and index disagree.");
      const start = range?.start ?? 0,
        end = range?.end ?? 0;
      const lines = text.slice(0, start).split(/\r\n|[\n\r\u2028\u2029]/);
      const column = (lines.at(-1)?.length ?? 0) + 1;
      const from = Math.max(0, start - 350);
      const to = Math.min(text.length, start + 5000, end + (range ? 550 : 5000));
      block.before(
        el(
          "h3",
          "",
          `Line ${lines.length}, column ${column} · ${graph.index.revision.slice(7, 15)}`,
        ),
      );
      const highlight = el("mark", "", text.slice(start, Math.min(end, to)));
      block.replaceChildren(
        from ? "…" : "",
        text.slice(from, start),
        highlight,
        text.slice(end, to),
        to < text.length ? "…" : "",
      );
      function reveal() {
        const mark = block.querySelector("mark");
        if (range && mark)
          block.scrollTop =
            mark.getBoundingClientRect().top - block.getBoundingClientRect().top - 50;
      }
      reveal();
      if (from || to < text.length) {
        const expand = button(
          "Show full module",
          () => {
            block.replaceChildren(
              text.slice(0, start),
              el("mark", "", text.slice(start, end)),
              text.slice(end),
            );
            expand.remove();
            reveal();
          },
          "link",
        );
        block.before(expand);
      }
    } catch (error) {
      if (!controller.signal.aborted)
        block.textContent = error instanceof Error ? error.message : "Source unavailable";
    }
  }
  function section<T>(label: string, items: readonly T[], render: (item: T) => HTMLElement) {
    if (!items.length) return;
    body.append(el("h3", "", `${label} · ${items.length}`));
    const box = el("div", "section");
    let shown = 0;
    const more = button("Show more", append, "link");
    function append() {
      more.remove();
      for (const item of items.slice(shown, shown + 40)) box.append(render(item));
      shown += 40;
      if (shown < items.length) box.append(more);
    }
    append();
    body.append(box);
  }
  function dependency(graph: Graph, link: Link) {
    const { from, to, declaration: d } = link;
    const card = el("div", "relationship");
    card.append(
      el("small", "", d.kind + (d.typeOnly ? " · type only" : "")),
      button(from.path, () => inspect(graph, from), "link"),
      icon("arrow"),
      to
        ? button(to.path, () => inspect(graph, to), "link")
        : el("span", "gap", `${d.specifier} · unresolved`),
    );
    for (const binding of d.bindings) {
      const id = binding.target;
      const target = id ? graph.files.get(id.split("#")[0] ?? "") : undefined;
      card.append(
        target
          ? button(binding.name, () => inspect(graph, target, id ?? undefined), "binding", "code")
          : el("span", "gap", `${binding.name} · unresolved`),
      );
    }
    card.append(button("View declaration", () => code(graph, from, d.range), "link", "code"));
    return card;
  }
  function bundle(graph: Graph, links: Link[]) {
    select();
    start("Connection", `Static declarations · ${graph.index.revision.slice(7, 15)}`);
    section("Evidence", links, (link) => dependency(graph, link));
  }
  function inspect(graph: Graph, file: IndexedModule, symbolId?: string, back?: () => void) {
    inspected = symbolId ? { file: file.id, symbol: symbolId } : { file: file.id };
    select(file.id, symbolId, graph.owners.get(file.id)?.key);
    const symbol = file.symbols.find((s) => s.id === symbolId);
    if (symbol) {
      start(symbol.name, file.path);
      body.append(
        button(
          back ? "Back to finding" : "Module details",
          back ?? (() => inspect(graph, file)),
          "link",
          "back",
        ),
      );
      if (canTrace(symbol.id)) {
        body.append(button("Trace function", () => begin(symbol.id), "link", "trace"));
      }
      section("Declarations", symbol.declarations, (d) =>
        button(d.kind, () => code(graph, file, d.range, back), "link", "code"),
      );
      const uses = graph.index.modules.flatMap((m) =>
        m.references
          .filter((r) => r.target === symbol.id)
          .map((r) => ({ file: m, range: r.range })),
      );
      section("Identifier uses", uses, (u) =>
        button(
          `${u.file.path} · ${u.range.start}`,
          () => code(graph, u.file, u.range, back),
          "link",
          "code",
        ),
      );
      return;
    }
    start(basename(file.path), file.path);
    body.append(button("View source", () => code(graph, file), "link", "code"));
    section("Symbols", file.symbols, (s) =>
      button(s.name, () => inspect(graph, file, s.id), "link", "code"),
    );
    section("Outgoing", file.dependencies, (d) =>
      button(
        d.specifier + (d.target ? "" : " · unresolved"),
        () =>
          bundle(graph, [
            { from: file, to: d.target ? graph.files.get(d.target) : undefined, declaration: d },
          ]),
        "link",
        "arrow",
      ),
    );
    section("Incoming", graph.incoming.get(file.id) ?? [], (link) =>
      button(link.from.path, () => bundle(graph, [link]), "link", "back"),
    );
  }
  return { close, inspect, bundle, start, section, code, current: () => inspected };
}
