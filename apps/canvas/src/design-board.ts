import { button, el, svg } from "./dom.js";
import { pathOf, visibleComponents, type Workspace, wires } from "./proposal-view.js";

const width = 272,
  gutter = 172,
  inset = 42,
  header = 66,
  row = 54;
interface Anchor {
  x: number;
  y: number;
  side: number;
}

function connector(a: Anchor, b: Anchor, lane: number) {
  const sx = a.x,
    ex = b.x,
    sy = a.y,
    ey = b.y;
  if (a.side === b.side) {
    const x = sx + a.side * (32 + (lane % 5) * 9);
    const bend = sy === ey ? 22 : 0;
    return `M${sx} ${sy - bend} C${x} ${sy - bend} ${x} ${ey + bend} ${ex} ${ey + bend}`;
  }
  const control = a.side * (gutter * 0.6);
  return `M${sx} ${sy} C${sx + control} ${sy} ${ex - control} ${ey} ${ex} ${ey}`;
}

export function designBoard(view: Workspace, focus: string[], baseline: boolean, compact: boolean) {
  const { draft, tool } = view;
  const design = baseline ? draft.at(0) : draft.design;
  const { ids, total } = visibleComponents(draft, focus);
  const visible = ids.filter((id) => !baseline || draft.base.paths.has(id));
  const sheet = el("div", "drawing");
  if (!visible.length) {
    const blank = el("div", "blank");
    blank.append(
      el("strong", "", baseline ? "No indexed components in view" : "Start with a component"),
      el(
        "span",
        "",
        baseline
          ? "Switch to Proposed to see draft changes."
          : draft.base.context
            ? "Select an indexed module or add a component, then declare its ports."
            : "Add a proposed component, then declare its ports.",
      ),
    );
    sheet.append(blank);
    return { sheet, total, shown: 0 };
  }
  const layer = svg("svg", { class: "connections", "aria-label": "Design connections" });
  const defs = svg("defs", {});
  for (const kind of ["added", "indexed", "removed"]) {
    const marker = svg("marker", {
      id: "tip-" + kind,
      markerWidth: 8,
      markerHeight: 8,
      refX: 7,
      refY: 4,
      orient: "auto",
    });
    marker.append(svg("path", { d: "M0 0L7 4L0 8Z", class: kind }));
    defs.append(marker);
  }
  layer.append(defs);
  sheet.append(layer);
  const nodes = new Map<string, Anchor>(),
    ports = new Map<number, Anchor>();
  let y = compact ? 16 : inset;
  let dragging: number | undefined;
  const paired = !compact && visible.length > 1;
  const columns = paired ? 2 : 1;
  for (let i = 0; i < visible.length; i += columns) {
    let height = 0;
    for (const [column, key] of visible.slice(i, i + columns).entries()) {
      const list = [...design.ports].filter(([, p]) => p.component === key);
      const x = (compact ? 12 : inset) + column * (width + gutter),
        side = column === 0 ? 1 : -1;
      const anchor = { x: column === 0 ? x + width : x, y: y + header / 2, side };
      nodes.set(key, anchor);
      const card = el("div", "design-node");
      card.dataset["component"] = key;
      card.classList.toggle("right-side", column === 1);
      card.classList.toggle("chosen", tool.kind === "component" && tool.id === key);
      Object.assign(card.style, { left: x + "px", top: y + "px", width: width + "px" });
      const name = pathOf(draft, key);
      const title = button(name, () => view.show({ kind: "component", id: key }), "module-heading");
      title.style.height = header + "px";
      title.prepend(
        el("small", "", draft.base.paths.has(key) ? "Indexed module" : "Proposed component"),
      );
      card.append(title);
      if (!list.length) {
        const hint = button(
          baseline || view.locked ? "Inspect module" : "Declare a port",
          () => view.show({ kind: "component", id: key }),
          "port-hint",
          baseline ? "code" : "plus",
        );
        hint.style.height = row + "px";
        card.append(hint);
      }
      for (const [index, [id, port]] of list.entries()) {
        ports.set(id, { ...anchor, y: y + header + row * (index + 0.5) });
        const out = port.direction === "output";
        const item = button(port.name, () => view.choosePort(id), "socket " + port.direction);
        item.setAttribute(
          "aria-label",
          `${name} · ${port.direction} ${port.name} · ${port.channel} ${port.contract}`,
        );
        item.style.height = row + "px";
        item.append(el("small", "", `${out ? "OUT" : "IN"} · ${port.channel} · ${port.contract}`));
        item.title = item.getAttribute("aria-label") ?? "";
        if (tool.kind === "wire" && (tool.output === id || tool.input === id))
          item.classList.add("chosen");
        item.disabled = view.locked;
        item.draggable = out && !view.locked;
        item.ondragstart = (event) => {
          if (!out || !event.dataTransfer) return;
          dragging = id;
          event.dataTransfer.setData("application/x-codemap-port", String(id));
          event.dataTransfer.effectAllowed = "link";
        };
        item.ondragend = () => {
          dragging = undefined;
        };
        item.ondragover = (event) => {
          if (!out && dragging) event.preventDefault();
        };
        item.ondrop = (event) => {
          if (out || !dragging) return;
          event.preventDefault();
          view.show({
            kind: "wire",
            output: dragging,
            input: id,
            replace: tool.kind === "wire" ? tool.replace : null,
          });
        };
        card.append(item);
      }
      height = Math.max(height, header + row * Math.max(1, list.length));
      sheet.append(card);
    }
    y += height + (compact ? 20 : 48);
  }
  const fullWidth = 2 * inset + width + (paired ? width + gutter : 0);
  Object.assign(sheet.style, { width: fullWidth + "px", height: y + "px" });
  layer.setAttribute("width", String(fullWidth));
  layer.setAttribute("height", String(y));
  for (const [i, edge] of wires(draft, design, visible).entries()) {
    // Separate reciprocal declarations and removals without moving declared ports.
    const offset = (edge.status === "removed" ? 18 : 7) * (edge.from < edge.to ? 1 : -1);
    const anchor = (id: string) => {
      const point = nodes.get(id);
      return point && { ...point, y: point.y + offset };
    };
    const a = edge.output ? ports.get(edge.output) : anchor(edge.from);
    const b = edge.input ? ports.get(edge.input) : anchor(edge.to);
    const first = edge.ids[0];
    if (!a || !b || !first) continue;
    const d = connector(a, b, i);
    const group = svg("g", {
      class: edge.status,
      tabindex: 0,
      role: "button",
      "aria-label": `${edge.status} · ${pathOf(draft, edge.from)} to ${pathOf(draft, edge.to)} · ${edge.ids.length}`,
    });
    const open = () =>
      view.show(
        edge.ids.length === 1 ? { kind: "link", id: first } : { kind: "component", id: edge.from },
      );
    group.onclick = open;
    group.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        open();
      }
    };
    group.append(
      svg("path", { class: "target", d }),
      svg("path", { class: "stroke", d, "marker-end": `url(#tip-${edge.status})` }),
      svg("circle", {
        cx: a.x,
        cy: a.y - (edge.from === edge.to ? 22 : 0),
        r: 3,
        fill: "var(--edge)",
      }),
    );
    if (edge.ids.length > 1) {
      const label = svg("text", { x: a.x + 20 * a.side, y: a.y - 6, "text-anchor": "middle" });
      label.textContent = String(edge.ids.length);
      group.append(label);
    }
    layer.append(group);
  }
  return { sheet, total, shown: visible.length };
}
