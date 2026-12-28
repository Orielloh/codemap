const paths: Record<string, string> = {
  design: "M4 5h6v6H4zM14 14h6v6h-6zM10 8h5q2 0 2 2v4M4 16v4h4M6 18l5-5",
  undo: "M4 10h10a6 6 0 0 1 0 12h-3M10 4l-6 6 6 6",
  redo: "M20 10H10a6 6 0 0 0 0 12h3M14 4l6 6-6 6",
  save: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
  health: "M2 12h5l3-8 4 16 3-8h5",
  trace:
    "M8 5a3 3 0 1 0 -6 0a3 3 0 1 0 6 0 M22 6a3 3 0 1 0 -6 0a3 3 0 1 0 6 0 M15 19a3 3 0 1 0 -6 0a3 3 0 1 0 6 0 M5 8v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9 M12 13v3",
  repo: "M5 20V5a2 2 0 012-2h12v15H7a2 2 0 100 4h12v-4 M9 7h5",
  search: "M17 17l5 5 M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
  refresh: "M3 10a9 9 0 0115-5l3 3m0-6v6h-6M21 14a9 9 0 01-15 5l-3-3m0 6v-6h6",
  help: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 5 2.3Q12 12.5 12 14m0 3v.1",
  sidebar: "M3 4h18v16H3zM9 4v16",
  collapse: "M8 2h14v14M3 7h14v14H3zM7 14h6",
  map: "M3 4h7v6H3zM14 14h7v6h-7zM6 10v7h8M10 7h8v7",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5",
  filter:
    "M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  down: "M6 9l6 6 6-6",
  right: "M9 6l6 6-6 6",
  back: "M20 12H4m6-6-6 6 6 6",
  minus: "M5 12h14",
  plus: "M5 12h14M12 5v14",
  x: "M6 6l12 12M6 18 18 6",
  fit: "M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5",
  reset: "M3 5v6h6M3 11a9 9 0 1 1 2 7",
  layers: "M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  terminal: "M3 4h18v16H3zM7 9l3 3-3 3m6 0h4",
  cube: "M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5",
  flask: "M9 3h6m-5 0v7l-6 9q-1 2 2 2h12q3 0 2-2l-6-9V3M8 14h8",
  chart: "M4 19V9M10 19V4m6 15v-7m5 7H2",
  canvas: "M3 4h18v16H3zM3 9h18M8 9v11",
  folder: "M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2z",
  expand: "M14 4h6v6m0-6-6 6m-4 4-6 6m0-6v6h6",
  pin: "M15 3l6 6-4 1-4 5-1 4-7-7 4-1 5-4zM8 16l-5 5",
  arrow: "M3 12h17m-6-6 6 6-6 6",
  swap: "M4 8h15m-4-4 4 4-4 4M20 16H5m4-4-4 4 4 4",
  compass: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM16.2 7.8l-2.1 6.3-6.3 2.1 2.1-6.3z",
  play: "M6 4l14 8-14 8z",
  pause: "M6 4h4v16H6zM14 4h4v16h-4z",
  diff: "M6 6a2 2 0 1 0 0 .01M6 18a2 2 0 1 0 0 .01M18 18a2 2 0 1 0 0 .01M6 8v8M18 16V9a3 3 0 0 0-3-3h-3m3-3-3 3 3 3",
  guide:
    "M2 5a2 2 0 0 1 2-2h6a3 3 0 0 1 3 3v14a2 2 0 0 0-2-2H4a2 2 0 0 1-2-2zM22 5a2 2 0 0 0-2-2h-6a3 3 0 0 0-3 3v14a2 2 0 0 1 2-2h7a2 2 0 0 0 2-2z",
  plain:
    "M4 5h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4v-4H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM7 10h10M7 14h6",
  shield: "M12 3l8 3v6c0 5-3.4 8.2-8 9.5-4.6-1.3-8-4.5-8-9.5V6l8-3z",
  code: "M7 7l-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
};

export function get(id: string) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element ${id}`);
  return node;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") {
  const e = document.createElement(tag);
  e.className = cls;
  e.textContent = text;
  return e;
}

export function skeletonRows(count = 5): DocumentFragment {
  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    const row = el("div", "skeleton-card");
    row.setAttribute("aria-hidden", "true");
    row.append(el("div", "skeleton-line w-60"), el("div", "skeleton-line w-90"));
    frag.append(row);
  }
  return frag;
}
export function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, number | string> = {},
) {
  const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) e.setAttribute(key, String(value));
  return e;
}
export function icon(name: string) {
  const e = svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", class: "icon" });
  e.append(svg("path", { d: paths[name] ?? "" }));
  return e;
}
export function button(label: string, action: () => void, cls = "", glyph?: string) {
  const b = el("button", cls);
  b.type = "button";
  if (glyph) b.append(icon(glyph));
  b.append(el("span", "label", label));
  b.onclick = action;
  return b;
}
export function downloadJson(name: string, value: unknown) {
  const file = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(file);
  const link = el("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function fileExtBadge(path: string): { readonly label: string; readonly cls: string } {
  if (/\.tsx$/i.test(path)) return { label: "TSX", cls: "ts ext-tsx" };
  if (/\.jsx$/i.test(path)) return { label: "JSX", cls: "ts ext-jsx" };
  if (/\.[cm]?js$/i.test(path)) return { label: "JS", cls: "ts ext-js" };
  if (/\.py$/i.test(path)) return { label: "PY", cls: "ts ext-py" };
  if (/\.go$/i.test(path)) return { label: "GO", cls: "ts ext-go" };
  if (/\.rs$/i.test(path)) return { label: "RS", cls: "ts ext-rs" };
  return { label: "TS", cls: "ts" };
}

export function fileButton(label: string, action: () => void) {
  const b = button(label, action, "file");
  const badge = fileExtBadge(label);
  b.prepend(el("span", badge.cls, badge.label));
  return b;
}

export function category(name: string) {
  if (/test|spec/i.test(name)) return "flask";
  if (/bench/i.test(name)) return "chart";
  if (/cli|terminal/i.test(name)) return "terminal";
  if (/canvas|web|ui/i.test(name)) return "canvas";
  if (/analysis|analyzer/i.test(name)) return "layers";
  return "cube";
}
