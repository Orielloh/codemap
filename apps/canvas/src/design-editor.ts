import { type Connection, ProposalError } from "@codemap/air";
import { source } from "./data.js";
import { button, el } from "./dom.js";
import { reviewImplementation } from "./implementation-review.js";
import { describe, endpoints, pathOf, type Workspace } from "./proposal-view.js";

export function field(title: string, control: HTMLElement) {
  const label = el("label", "design-field", title);
  label.append(control);
  return label;
}
export function input(placeholder: string) {
  const control = el("input");
  control.placeholder = placeholder;
  control.required = true;
  control.maxLength = 500;
  return control;
}
export function submit(label: string) {
  const action = el("button", "primary", label);
  action.type = "submit";
  return action;
}

function addComponent(view: Workspace, body: HTMLElement) {
  const { draft } = view;
  if (draft.base.context || draft.design.components.size) {
    const find = input("Search components");
    find.required = false;
    const list = el("div", "module-results");
    function search() {
      const term = find.value.toLowerCase();
      list.replaceChildren();
      for (const group of [draft.design.components, draft.base.paths])
        for (const [id, path] of group) {
          if (!path.toLowerCase().includes(term)) continue;
          list.append(button(path, () => view.show({ kind: "component", id }), "plain", "code"));
          if (list.childElementCount === 30) {
            list.append(el("small", "", "Refine search to see other modules."));
            return;
          }
        }
      if (!list.childElementCount) list.append(el("small", "", "No matching modules."));
    }
    find.oninput = search;
    search();
    body.append(field("Bring into view", find), list);
  }
  if (view.locked) return;
  const form = el("form");
  const path = input("services/archive.ts");
  form.append(field("New component path", path), submit("Add component"));
  form.onsubmit = (e) => {
    e.preventDefault();
    view.record({ kind: "component", path: path.value.trim() });
  };
  body.append(form);
}

function addPort(view: Workspace, component: string) {
  const form = el("form");
  const name = input("Publish document");
  const direction = el("select"),
    channel = el("select");
  direction.append(new Option("Output", "output"), new Option("Input", "input"));
  for (const kind of ["request", "event", "stream"]) channel.append(new Option(kind, kind));
  const contract = input("Document@1");
  const pair = el("div", "pair");
  pair.append(field("Direction", direction), field("Channel", channel));
  form.append(
    field("Port name", name),
    pair,
    field("Payload contract", contract),
    submit("Declare port"),
  );
  form.onsubmit = (e) => {
    e.preventDefault();
    const mode = channel.value;
    if (mode !== "request" && mode !== "event" && mode !== "stream") return;
    view.record({
      kind: "port",
      component,
      name: name.value.trim(),
      direction: direction.value === "input" ? "input" : "output",
      channel: mode,
      contract: contract.value.trim(),
    });
  };
  return form;
}

function component(view: Workspace, body: HTMLElement, id: string) {
  const { draft } = view;
  body.append(el("h3", "", pathOf(draft, id)));
  const names = view.workflows.get(id);
  if (names?.length) body.append(el("p", "", `Indexed workflows · ${names.join(", ")}`));
  if (!view.locked) body.append(addPort(view, id));
  const links = [...(draft.base.outgoing.get(id) ?? [])];
  for (const [key, edge] of draft.design.connections) if (edge.from === id) links.push(key);
  if (!links.length) return;
  body.append(el("h4", "", `Outgoing dependencies · ${links.length}`));
  let shown = 0;
  const more = button("Show more", append, "plain");
  function append() {
    more.remove();
    for (const key of links.slice(shown, shown + 30)) {
      const edge = endpoints(draft, key);
      if (!edge) continue;
      const declaration = view.graph?.declarations.get(key)?.declaration;
      const label = declaration
        ? `${draft.design.removed.has(key) ? "Removed · " : ""}${declaration.kind} · offset ${declaration.range.start}`
        : "Proposed";
      const link = button(
        pathOf(draft, edge.to),
        () => view.show({ kind: "link", id: key }),
        "dependency",
      );
      link.prepend(el("small", "", label));
      body.append(link);
    }
    shown += 30;
    if (shown < links.length) body.append(more);
  }
  append();
}

function inspectLink(view: Workspace, body: HTMLElement, id: string, signal: AbortSignal) {
  const { draft } = view;
  const edge = endpoints(draft, id);
  if (!edge) return;
  const added = draft.design.connections.get(id);
  const removed = draft.design.removed.has(id);
  body.append(
    el(
      "h4",
      "",
      removed ? "Proposed removal" : added ? "Proposed connection" : "Indexed declaration",
    ),
  );
  for (const [direction, key] of [
    ["From", edge.from],
    ["To", edge.to],
  ] as const) {
    body.append(
      el("small", "", direction),
      button(pathOf(draft, key), () => view.show({ kind: "component", id: key }), "plain", "cube"),
    );
  }
  if (added)
    body.append(
      el(
        "p",
        "",
        `${draft.design.ports.get(added.output)?.name} → ${draft.design.ports.get(added.input)?.name} · ${draft.design.ports.get(added.output)?.contract}`,
      ),
    );
  const link = view.graph?.declarations.get(id);
  const context = draft.base.context;
  if (link && context) {
    const { range } = link.declaration;
    const code = el("pre", "", "Loading declaration…");
    body.append(
      el("small", "", `${link.declaration.kind} · offsets ${range.start}–${range.end}`),
      code,
    );
    void source(edge.from, context.revision, signal)
      .then((text) => {
        if (!signal.aborted) code.textContent = text.slice(range.start, range.end);
      })
      .catch((error) => {
        if (!signal.aborted)
          code.textContent = error instanceof Error ? error.message : "Source unavailable.";
      });
  }
  const workflows = new Set([
    ...(view.workflows.get(edge.from) ?? []),
    ...(view.workflows.get(edge.to) ?? []),
  ]);
  if (workflows.size)
    body.append(el("p", "", `Workflows touching these modules · ${[...workflows].join(", ")}`));
  if (removed || view.locked) return;
  body.append(
    el(
      "p",
      "",
      "Check callers, side effects and authorization before implementation. Each action affects only this relationship.",
    ),
    button(
      "Redirect",
      () => view.show({ kind: "wire", output: added?.output ?? 0, replace: id }),
      "primary",
      "arrow",
    ),
    button(
      "Propose disconnect",
      () => view.record({ kind: "disconnect", link: id }),
      "danger",
      "minus",
    ),
  );
}

function connection(view: Workspace, body: HTMLElement) {
  const { draft, tool } = view;
  if (tool.kind !== "wire" || view.locked) return;
  const replace = tool.replace;
  const prior = replace ? endpoints(draft, replace) : undefined;
  if (prior)
    body.append(
      el(
        "p",
        "",
        `Replace ${pathOf(draft, prior.from)} → ${pathOf(draft, prior.to)} in one change.`,
      ),
    );
  const output = el("select"),
    target = el("select");
  output.append(new Option("Choose output", "0"));
  target.append(new Option("Choose input", "0"));
  for (const [id, port] of draft.design.ports) {
    if (port.direction === "output" && prior && port.component !== prior.from) continue;
    const option = new Option(
      `${pathOf(draft, port.component)} / ${port.name} · ${port.channel} ${port.contract}`,
      String(id),
    );
    (port.direction === "input" ? target : output).append(option);
  }
  output.value = String(tool.output);
  target.value = String(tool.input ?? 0);
  const feedback = el("div", "validation");
  feedback.setAttribute("role", "status");
  const proposed = (): Connection => ({
    kind: "connect",
    output: Number(output.value),
    input: Number(target.value),
    replace,
  });
  const save = button(
    replace ? "Confirm redirect" : "Confirm connection",
    () => view.record(proposed()),
    "primary",
  );
  function preview() {
    const change = proposed();
    view.tool = { kind: "wire", output: change.output, input: change.input, replace };
    save.disabled = true;
    feedback.className = "validation";
    if (!change.output || !change.input) {
      feedback.textContent =
        "Declare an output and an input on different components. Select ports on the board or in the lists.";
      return;
    }
    try {
      const warnings = draft.preview(change);
      feedback.textContent = warnings.length
        ? warnings.join("\n")
        : "Compatible declared contracts. Check behavior and access before implementation.";
      feedback.classList.add(warnings.length ? "caution" : "valid");
      save.disabled = false;
    } catch (error) {
      if (!(error instanceof ProposalError)) throw error;
      feedback.classList.add("invalid");
      feedback.textContent = error.message;
    }
  }
  output.onchange = target.onchange = preview;
  preview();
  body.append(
    el("h3", "", replace ? "Redirect dependency" : "Connect ports"),
    field("Output", output),
    field("Input", target),
    feedback,
    save,
    button("Cancel connection", () => view.show({ kind: "add" }), "plain", "x"),
  );
}

function history(view: Workspace, body: HTMLElement) {
  const { draft } = view;
  const state = draft.design;
  body.append(
    el("h4", "", "Acceptance check"),
    el("p", "", draft.acceptance),
    button("Review implementation", () => view.show({ kind: "implementation" }), "primary", "code"),
    el("h4", "", `Base → v${draft.head}`),
    el(
      "p",
      "",
      `New components ${state.components.size} · Ports ${state.ports.size} · Added connections ${state.connections.size} · Removed declarations ${state.removed.size}`,
    ),
    el("h4", "", "All versions"),
  );
  for (const version of [...draft.versions].reverse()) {
    const item = button(describe(draft, version), () => view.select(version.id), "version");
    item.setAttribute("aria-current", String(version.id === draft.head));
    item.prepend(el("small", "", `v${version.parent} → v${version.id}`));
    for (const warning of version.warnings) item.append(el("small", "caution", warning));
    body.append(item);
  }
  body.append(button("v0 · Original base", () => view.select(0), "plain", "layers"));
}

export function edit(view: Workspace, signal: AbortSignal) {
  const body = el("div", "editor");
  const tool = view.tool;
  switch (tool.kind) {
    case "implementation":
      reviewImplementation(view, body, signal);
      break;
    case "add":
      addComponent(view, body);
      break;
    case "history":
      history(view, body);
      break;
    case "component":
      component(view, body, tool.id);
      break;
    case "link":
      inspectLink(view, body, tool.id, signal);
      break;
    case "wire":
      connection(view, body);
      break;
  }
  return body;
}
