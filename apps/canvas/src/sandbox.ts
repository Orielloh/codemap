import { Proposal, ProposalError, proposalBase } from "@codemap/air";
import { record } from "./data.js";
import { field, input, submit } from "./design-editor.js";
import { button, el, get, icon } from "./dom.js";
import type { Graph } from "./graph.js";
import { loadDiagnostics } from "./health-model.js";
import { workbench } from "./workbench.js";

export function sandbox() {
  const element = get("sandbox");
  if (!(element instanceof HTMLDialogElement)) throw new Error("Missing design dialog.");
  const dialog = element;
  let graph: Graph | undefined;
  let live = false;
  let active: ReturnType<typeof workbench> | undefined;
  let request: AbortController | undefined;

  function update(model: Graph | undefined, current: boolean) {
    graph = model;
    live = current;
    const context = active?.context;
    if (context)
      active?.lock(
        !live ||
          context.revision !== model?.index.revision ||
          context.repository !== model.index.repository ||
          context.analyzer !== model.index.analyzer,
      );
  }
  function discard() {
    if (!window.confirm("Discard this draft and all its versions? Export first to keep a copy."))
      return;
    active?.stop();
    active = undefined;
    start();
  }
  function start() {
    dialog.classList.remove("expanded");
    const intro = el("div", "draft-start");
    const bar = el("div", "draft-bar");
    bar.append(
      icon("design"),
      el("strong", "", "Proposal sandbox"),
      button("Close", () => dialog.close(), "", "x"),
    );
    const form = el("form");
    const objective = input("Route uploads through a shared gateway");
    const check = input("Authorized uploads preserve their original output");
    const basis = el("select");
    const model = live ? graph : undefined;
    if (model)
      basis.append(
        new Option(
          `Indexed · ${model.index.repository} / ${model.index.revision.slice(7, 17)}`,
          "indexed",
        ),
      );
    basis.append(new Option("Blank architecture", "blank"));
    const message = el("div", "design-error");
    message.setAttribute("role", "alert");
    const create = submit("Start proposal");
    const open = el("input");
    open.type = "file";
    open.accept = ".json,application/json";
    const load = button("Open proposal JSON", () => open.click(), "plain", "folder");
    open.hidden = true;
    form.append(
      field("Starting point", basis),
      field("Objective", objective),
      field("Acceptance check", check),
      message,
      create,
    );
    async function begin(file?: File) {
      request?.abort();
      const operation = new AbortController();
      request = operation;
      create.disabled = load.disabled = basis.disabled = true;
      message.textContent = "";
      create.textContent = "Preparing…";
      try {
        if (file && file.size > 4 * 1024 * 1024)
          throw new ProposalError("Proposal files must be under 4 MiB.");
        const value: unknown = file ? JSON.parse(await file.text()) : undefined;
        const indexed = file ? record(value) && value["base"] !== null : basis.value === "indexed";
        if (indexed && !model)
          throw new ProposalError("Wait for a live index before opening this proposal.");
        const current = indexed ? model : undefined;
        const report = current ? await loadDiagnostics(current, operation.signal) : undefined;
        if (operation.signal.aborted) return;
        if (current && (!live || graph !== current))
          throw new ProposalError("The index changed. Close and reopen Design.");
        const base = proposalBase(current?.index, report);
        const draft = file
          ? Proposal.restore(base, value)
          : new Proposal(base, objective.value.trim(), check.value.trim());
        active = workbench(dialog, draft, current, report, discard);
        active.mount();
      } catch (error) {
        if (operation.signal.aborted) return;
        message.textContent =
          error instanceof SyntaxError
            ? "Invalid proposal JSON."
            : error instanceof Error
              ? error.message
              : "Could not open this proposal.";
      } finally {
        create.disabled = load.disabled = basis.disabled = false;
        create.textContent = "Start proposal";
        open.value = "";
      }
    }
    open.onchange = () => {
      const file = open.files?.[0];
      if (file) void begin(file);
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      void begin();
    };
    intro.append(
      bar,
      el(
        "p",
        "",
        "Explore changes in this tab. Export the draft to keep its versions after a reload.",
      ),
      form,
      open,
      load,
    );
    dialog.replaceChildren(intro);
    objective.focus();
  }
  get("design").onclick = () => {
    dialog.showModal();
    if (active) active.mount();
    else start();
  };
  dialog.onkeydown = (e) => active?.keys(e);
  dialog.onclose = () => {
    request?.abort();
    active?.stop();
    dialog.replaceChildren();
    get("design").focus({ preventScroll: true });
  };
  return { update };
}
