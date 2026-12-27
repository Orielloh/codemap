import { type Diagnostics, type Proposal, ProposalError } from "@codemap/air";
import { designBoard } from "./design-board.js";
import { edit } from "./design-editor.js";
import { button, downloadJson, el, icon } from "./dom.js";
import type { Graph } from "./graph.js";
import { affected, endpoints, type Tool, type Workspace } from "./proposal-view.js";

export function workbench(
  dialog: HTMLDialogElement,
  draft: Proposal,
  graph: Graph | undefined,
  report: Diagnostics | undefined,
  discard: () => void,
) {
  const root = el("div", "workbench"),
    sidebar = el("div", "design-sidebar"),
    canvas = el("div", "design-canvas");
  const error = el("div", "design-error");
  error.setAttribute("role", "alert");
  const selection: string[] = [];
  let baseline = false;
  const compact = matchMedia("(max-width: 820px)");
  let request: AbortController | undefined;
  const view: Workspace = {
    draft,
    graph,
    workflows: new Map(report?.profiles.map((p) => [p.module, p.workflows])),
    tool: { kind: draft.versions.length ? "history" : "add" },
    locked: false,
    show,
    record,
    select: (id) => {
      draft.select(id);
      navigate();
    },
    choosePort(id) {
      const port = draft.design.ports.get(id);
      if (!port) return;
      const wire = view.tool.kind === "wire" ? view.tool : undefined;
      const output = port.direction === "output" ? id : (wire?.output ?? 0);
      const input = port.direction === "input" ? id : wire?.input;
      show({ kind: "wire", output, ...(input ? { input } : {}), replace: wire?.replace ?? null });
    },
  };
  function include(ids: string[]) {
    for (const id of ids) {
      if (selection.includes(id)) continue;
      selection.push(id);
      if (selection.length > 24) selection.shift();
    }
  }
  function show(tool: Tool) {
    if (tool.kind === "component") include([tool.id]);
    if (tool.kind === "link") {
      const link = endpoints(draft, tool.id);
      if (link) include([link.from, link.to]);
    }
    view.tool = tool;
    baseline = false;
    render();
    const first = sidebar.querySelector<HTMLElement>(
      ".editor input, .editor select, .editor button[aria-current=true], .editor button",
    );
    if (document.activeElement === document.body || document.activeElement === dialog)
      first?.focus({ preventScroll: true });
    if (tool.kind === "component") {
      const node = [...canvas.querySelectorAll<HTMLElement>("[data-component]")].find(
        (n) => n.dataset["component"] === tool.id,
      );
      node?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }
  function record(change: Parameters<Proposal["record"]>[0]) {
    if (view.locked) return;
    try {
      const version = draft.record(change);
      const ids = affected(draft, version);
      include(ids);
      if (change.kind === "component" || change.kind === "port")
        show({
          kind: "component",
          id: change.kind === "port" ? change.component : `component:${version.id}`,
        });
      else if (change.kind === "connect") show({ kind: "link", id: `connection:${version.id}` });
      else show({ kind: "history" });
    } catch (reason) {
      if (!(reason instanceof ProposalError)) throw reason;
      error.textContent = reason.message;
      error.scrollIntoView({ block: "nearest" });
    }
  }
  function navigate() {
    const version = draft.versions[draft.head - 1];
    if (version) include(affected(draft, version));
    show({ kind: "history" });
  }
  const undo = button(
    "Undo",
    () => {
      draft.undo();
      navigate();
    },
    "",
    "undo",
  );
  const redo = button(
    "Redo",
    () => {
      draft.redo();
      navigate();
    },
    "",
    "redo",
  );
  const toolbar = el("div", "proposal-toolbar");
  const heading = el("div", "proposal-title");
  const title = el("strong", "", draft.objective);
  title.title = draft.objective;
  const version = el("small");
  heading.append(title, version);
  const close = button("Close", () => dialog.close(), "", "x");
  toolbar.append(
    icon("design"),
    heading,
    undo,
    redo,
    button(
      "Export JSON",
      () => downloadJson(`codemap-proposal-v${draft.head}.json`, draft.document()),
      "",
      "save",
    ),
    button("Discard", discard, "danger"),
    close,
  );
  const warning = el(
    "div",
    "stale-base",
    "The index changed or is unavailable. This draft is locked. Review or export it against the original revision.",
  );
  const board = el("div", "design-board"),
    strip = el("div", "design-strip");
  const toggle = button("Base", () => {
    baseline = !baseline;
    render();
  });
  const count = el("small");
  const key = el("span", "legend");
  for (const status of ["Indexed", "Added", "Removed"])
    key.append(el("span", status.toLowerCase(), status));
  strip.append(toggle, count, key);
  board.append(strip, canvas);
  root.append(toolbar, warning, sidebar, board);
  const tabs = el("div", "design-tabs");
  const add = button("Components", () => show({ kind: "add" }), "", "plus");
  const connect = button(
    "Connect",
    () => show({ kind: "wire", output: 0, replace: null }),
    "",
    "arrow",
  );
  const changes = button("History", () => show({ kind: "history" }), "", "layers");
  tabs.append(add, connect, changes);
  function render() {
    request?.abort();
    request = new AbortController();
    const context = draft.base.context;
    version.textContent = `Draft v${draft.head} · ${context ? context.repository + " / " + context.revision.slice(7, 17) : "Blank base"} · No source changes`;
    warning.hidden = !view.locked;
    undo.disabled = !draft.head;
    redo.disabled = !draft.canRedo;
    connect.disabled = view.locked;
    for (const [item, kind] of [
      [add, "add"],
      [connect, "wire"],
      [changes, "history"],
    ] as const)
      item.setAttribute(
        "aria-pressed",
        String(
          view.tool.kind === kind || (kind === "history" && view.tool.kind === "implementation"),
        ),
      );
    toggle.textContent = baseline ? "Show proposed" : "Show base";
    toggle.title = toggle.textContent;
    error.textContent = "";
    draw();
    if (baseline) {
      const summary = el("div", "editor");
      summary.append(
        el("h3", "", "Base architecture"),
        el(
          "p",
          "",
          "This view shows the original indexed declarations between visible modules. Choose Show proposed to resume editing.",
        ),
      );
      sidebar.replaceChildren(summary);
    } else sidebar.replaceChildren(tabs, error, edit(view, request.signal));
  }
  function draw() {
    const preview = designBoard(view, selection, baseline, compact.matches);
    count.textContent = `${baseline ? "Base" : "Proposed"} · ${preview.shown} of ${preview.total} in view`;
    canvas.replaceChildren(preview.sheet);
  }
  function mount() {
    compact.addEventListener("change", draw);
    dialog.classList.add("expanded");
    dialog.replaceChildren(root);
    render();
    close.focus();
  }
  function lock(stale: boolean) {
    if (stale === view.locked) return;
    view.locked = stale;
    if (stale) view.tool = { kind: "history" };
    if (dialog.open) render();
  }
  function keys(e: KeyboardEvent) {
    if (!(e.metaKey || e.ctrlKey) || e.target instanceof HTMLInputElement) return;
    const key = e.key.toLowerCase();
    if (key !== "z" && key !== "y") return;
    e.preventDefault();
    if (key === "y" || e.shiftKey) redo.click();
    else undo.click();
  }
  function stop() {
    request?.abort();
    compact.removeEventListener("change", draw);
  }
  return { mount, lock, keys, context: draft.base.context, stop };
}
