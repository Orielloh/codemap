import {
  defaultScopeForPath,
  directoryOf,
  type IndexedModule,
  type SourceRange,
} from "@codemap/air";
import { renderCodeLines } from "./code-view.js";
import { source } from "./data.js";
import { button, el, get, icon } from "./dom.js";
import { basename, classifySpecifier, type Graph, type Link } from "./graph.js";
import { getMcpBridge } from "./mcp-bridge.js";

export function inspector(
  begin: (id: string) => void,
  canTrace: (id: string) => boolean,
  openFileLogic?: (fileId: string) => void,
  openFunctionLogic?: (fileId: string, symbolId: string) => void,
  openRefactor?: (fileId: string, suggestedFolder?: string) => void,
  forbidLink?: (fromScope: string, toScope: string) => void,
) {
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
    body.replaceChildren(el("h2", "", name), ...(caption ? [el("p", "path", caption)] : []));
    body.focus({ preventScroll: true });
  }
  async function code(graph: Graph, file: IndexedModule, range?: SourceRange, back?: () => void) {
    start(basename(file.path), file.path);
    select(file.id, undefined, graph.owners.get(file.id)?.key);
    body.append(
      button(
        back ? "Back to issue" : "Back to file",
        back ?? (() => inspect(graph, file)),
        "link",
        "back",
      ),
    );
    const controller = new AbortController();
    request = controller;
    const block = el("div", "code-block", "Loading code…");
    body.append(block);
    try {
      const text = await source(file.id, graph.index.revision, controller.signal);
      if (controller.signal.aborted) return;
      if (text.length !== file.length) throw new Error("Code changed on disk. Refreshing…");
      const startOffset = range?.start ?? 0,
        endOffset = range?.end ?? 0;
      const lines = text.slice(0, startOffset).split(/\r\n|[\n\r\u2028\u2029]/);
      const column = (lines.at(-1)?.length ?? 0) + 1;
      const from = Math.max(0, startOffset - 450);
      const to = Math.min(text.length, startOffset + 6000, endOffset + (range ? 700 : 6000));
      if (range) {
        block.before(el("div", "code-meta", `Line ${lines.length}, col ${column}`));
      }
      block.replaceChildren(
        renderCodeLines(
          text,
          from,
          to,
          range ? startOffset : undefined,
          range ? endOffset : undefined,
        ),
      );
      function reveal() {
        const active = block.querySelector(".code-line.active");
        if (range && active) active.scrollIntoView({ block: "center" });
      }
      reveal();
      if (from || to < text.length) {
        const expand = button(
          "Show full file",
          () => {
            block.replaceChildren(
              renderCodeLines(
                text,
                0,
                text.length,
                range ? startOffset : undefined,
                range ? endOffset : undefined,
              ),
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
        block.textContent = error instanceof Error ? error.message : "Code unavailable.";
    }
  }
  function section<T>(label: string, items: readonly T[], render: (item: T) => HTMLElement) {
    if (!items.length) return;
    body.append(el("h3", "", `${label} (${items.length})`));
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
    const tag = d.kind === "re-export" ? "Re-export" : d.typeOnly ? "Type import" : "Import";
    const row = el("div", "rel-route");
    const providerNode = to
      ? (() => {
          const btn = button(basename(to.path), () => inspect(graph, to), "link");
          btn.title = to.path;
          return btn;
        })()
      : el("span", "gap", `${d.specifier} · ${classifySpecifier(d.specifier)}`);
    const consumerBtn = button(basename(from.path), () => inspect(graph, from), "link");
    consumerBtn.title = from.path;
    const verb = d.kind === "re-export" ? "re-exported by" : "imported into";
    row.append(providerNode, el("span", "rel-verb", verb), icon("arrow"), consumerBtn);
    card.append(el("small", "", tag), row);
    if (d.bindings.length) {
      const chips = el("div", "rel-bindings");
      for (const binding of d.bindings) {
        const id = binding.target;
        const target = id ? graph.files.get(id.split("#")[0] ?? "") : undefined;
        chips.append(
          target
            ? button(binding.name, () => inspect(graph, target, id ?? undefined), "chip")
            : el("span", "chip muted", binding.name),
        );
      }
      card.append(chips);
    }
    card.append(button("View in code", () => code(graph, from, d.range), "link", "code"));
    return card;
  }
  function bundle(graph: Graph, links: Link[]) {
    select();
    const first = links[0];
    const consumer = first ? basename(first.from.path) : "";
    const provider = first?.to ? basename(first.to.path) : (first?.declaration.specifier ?? "");
    const title =
      links.length === 1 && first ? `${provider} → ${consumer}` : `${links.length} supply links`;
    start(
      title,
      links.length === 1 && first ? `Supplied to ${first.from.path}` : "Provider → Consumer",
    );
    if (forbidLink && first?.to) {
      const fromScope = defaultScopeForPath(first.from.path);
      const toScope = defaultScopeForPath(first.to.path);
      if (fromScope !== toScope) {
        const actions = el("div", "inspector-actions");
        actions.append(
          button(
            `Forbid ${fromScope} ↛ ${toScope}`,
            () => forbidLink(fromScope, toScope),
            "forbid-link-btn",
            "shield",
          ),
        );
        body.append(actions);
      }
    }
    section("Imports & exports", links, (link) => dependency(graph, link));
  }
  function inspect(graph: Graph, file: IndexedModule, symbolId?: string, back?: () => void) {
    inspected = symbolId ? { file: file.id, symbol: symbolId } : { file: file.id };
    select(file.id, symbolId, graph.owners.get(file.id)?.key);
    const symbol = file.symbols.find((s) => s.id === symbolId);
    if (symbol) {
      start(symbol.name, file.path);
      const actions = el("div", "inspector-actions");
      actions.append(
        button(
          back ? "Back to issue" : "Back to file",
          back ?? (() => inspect(graph, file)),
          "link",
          "back",
        ),
      );
      if (canTrace(symbol.id)) {
        if (openFunctionLogic) {
          actions.append(
            button(
              "Logic diagram",
              () => openFunctionLogic(file.id, symbol.id),
              "primary-inline",
              "expand",
            ),
          );
        } else {
          actions.append(button("Trace calls", () => begin(symbol.id), "primary-inline", "trace"));
        }
      }
      body.append(actions);
      if (canTrace(symbol.id) && openFunctionLogic) {
        body.append(button("Trace callers & callees", () => begin(symbol.id), "link", "trace"));
      }
      const firstDecl = symbol.declarations[0];
      if (firstDecl) {
        body.append(
          button("View definition", () => code(graph, file, firstDecl.range, back), "link", "code"),
        );
      }
      const byFile = new Map<string, { file: IndexedModule; ranges: SourceRange[] }>();
      for (const m of graph.index.modules) {
        for (const r of m.references) {
          if (r.target !== symbol.id) continue;
          const entry = byFile.get(m.id) ?? { file: m, ranges: [] };
          entry.ranges.push(r.range);
          byFile.set(m.id, entry);
        }
      }
      section("Used in", [...byFile.values()], ({ file: user, ranges }) => {
        const label = ranges.length > 1 ? `${user.path} (${ranges.length}×)` : user.path;
        const btn = button(label, () => code(graph, user, ranges[0], back), "link", "code");
        btn.title = user.path;
        return btn;
      });
      return;
    }
    start(basename(file.path), file.path);
    const modIntent = graph.intent.modules[file.id];
    const mcpBridge = getMcpBridge();
    if (mcpBridge) {
      mcpBridge.attachContext({
        label: basename(file.path),
        path: file.path,
        detail: modIntent
          ? `${modIntent.roleLabel} — ${modIntent.intent}`
          : `${file.path} (${file.symbols.length} symbols)`,
        prompt: `Explain the role of ${file.path} in this architecture and how it connects to upstream and downstream modules.`,
      });
      const bridgeRow = el("div", "actions");
      if (mcpBridge.canAskAgent()) {
        bridgeRow.append(
          button(
            "Ask Agent",
            () =>
              mcpBridge.askAgent(
                `Explain ${file.path} (${modIntent?.roleLabel ?? "module"}) and its role in the architecture.`,
              ),
            "primary-inline",
            "guide",
          ),
        );
      }
      bridgeRow.append(
        button("Open Source", () => mcpBridge.openSource(file.path), "link", "code"),
      );
      body.append(bridgeRow);
    }
    const folderDir = directoryOf(file.path);
    const folderInfo = graph.folders.folders[folderDir];
    const placement = graph.folders.misplacedByModule[file.id];
    if (modIntent) {
      const intentCard = el("div", "intent-card");
      const top = el("div", "intent-card-top");
      top.append(
        el("span", `role-badge role-${modIntent.role}`, modIntent.roleLabel),
        el("span", "intent-metrics", `Feeds ${modIntent.fanIn} · Uses ${modIntent.fanOut}`),
      );
      intentCard.append(top, el("p", "intent-text", modIntent.intent));
      if (folderInfo) {
        const folderLine = el("div", "intent-folder-row");
        folderLine.append(
          icon("folder"),
          el("span", "intent-folder-path", `${folderInfo.path}/`),
          el("span", `cohesion-pill grade-${folderInfo.cohesionGrade}`, folderInfo.cohesionLabel),
        );
        intentCard.append(folderLine);
      }
      body.append(intentCard);
    }
    if (placement) {
      const alert = el("div", "placement-alert");
      const head = el("div", "placement-alert-head");
      head.append(
        el("span", "misplaced-pill", "Folder review"),
        el("strong", "", `→ ${placement.suggestedFolder}/`),
      );
      alert.append(head, el("p", "placement-alert-text", placement.reason));
      if (openRefactor) {
        alert.append(
          button(
            `Simulate move to ${placement.suggestedFolder}/ →`,
            () => openRefactor(file.id, placement.suggestedFolder),
            "placement-sim-btn",
            "swap",
          ),
        );
      }
      body.append(alert);
    }
    const fileActions = el("div", "inspector-actions");
    fileActions.append(button("View code", () => code(graph, file), "link", "code"));
    if (openRefactor) {
      fileActions.append(
        button(
          "Simulate move",
          () => openRefactor(file.id, placement?.suggestedFolder),
          "link",
          "swap",
        ),
      );
    }
    if (openFileLogic) {
      fileActions.append(
        button("Explore logic ↘", () => openFileLogic(file.id), "primary-inline", "expand"),
      );
    }
    body.append(fileActions);
    section("Symbols", file.symbols, (s) =>
      button(s.name, () => inspect(graph, file, s.id), "link", "code"),
    );
    section("Imports", file.dependencies, (d) => {
      const resolved = d.target ? graph.files.get(d.target) : undefined;
      const label = resolved
        ? basename(resolved.path)
        : `${d.specifier} · ${classifySpecifier(d.specifier)}`;
      const btn = button(
        label,
        () => bundle(graph, [{ from: file, to: resolved, declaration: d }]),
        "link",
        "arrow",
      );
      btn.title = resolved?.path ?? d.specifier;
      return btn;
    });
    section("Imported by", graph.incoming.get(file.id) ?? [], (link) => {
      const btn = button(link.from.path, () => bundle(graph, [link]), "link", "back");
      btn.title = link.from.path;
      return btn;
    });
  }
  return { close, inspect, bundle, start, section, code, current: () => inspected };
}
