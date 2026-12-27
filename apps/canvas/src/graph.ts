import {
  type ArchitectureIntent,
  analyzeArchitectureIntent,
  type IndexedModule,
  type IndexedSymbol,
  type ModuleDependency,
  type ProjectIndex,
} from "@codemap/air";

export type Lens = "all" | "imports" | "exports" | "types";
export type FlowDirection = "provides" | "depends";
export type Group = { key: string; name: string; files: IndexedModule[] };
export type Node = { key: string; group: Group; file?: IndexedModule };
export type Link = {
  from: IndexedModule;
  declaration: ModuleDependency;
  to: IndexedModule | undefined;
};
export type Bundle = { from: string; to: string; links: Link[] };

export const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export function classifySpecifier(specifier: string) {
  if (specifier.startsWith("node:")) return "Node built-in";
  if (specifier.startsWith("./") || specifier.startsWith("../")) return "Missing file";
  return "External package";
}

export function lineNumberAt(text: string, offset: number) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === "\n") line++;
  }
  return line;
}

export function matches(link: Link, lens: Lens) {
  const d = link.declaration;
  switch (lens) {
    case "all":
      return true;
    case "imports":
      return d.kind === "import";
    case "exports":
      return d.kind === "re-export";
    case "types":
      return d.typeOnly || d.bindings.some((b) => b.typeOnly);
  }
}

export function graphOf(index: ProjectIndex) {
  const files = new Map(index.modules.map((file) => [file.id, file]));
  const symbols = new Map<string, { file: IndexedModule; symbol: IndexedSymbol }>();
  const groups = new Map<string, Group>();
  const owners = new Map<string, Group>();
  const links: Link[] = [];
  const declarations = new Map<string, Link>();
  const incoming = new Map<string, Link[]>();
  for (const file of files.values()) {
    const directory = file.config.slice(0, Math.max(0, file.config.lastIndexOf("/")));
    const key = directory || (file.path.includes("/") ? file.path.split("/")[0] : undefined) || ".";
    let group = groups.get(key);
    if (!group) {
      group = { key, name: key === "." ? index.repository : basename(key), files: [] };
      groups.set(key, group);
    }
    group.files.push(file);
    for (const symbol of file.symbols) symbols.set(symbol.id, { file, symbol });
    owners.set(file.id, group);
    for (const declaration of file.dependencies) {
      const to = declaration.target ? files.get(declaration.target) : undefined;
      const link = { from: file, declaration, to };
      links.push(link);
      declarations.set(declaration.id, link);
      if (to) {
        const refs = incoming.get(to.id) ?? [];
        refs.push(link);
        incoming.set(to.id, refs);
      }
    }
  }
  const intent: ArchitectureIntent = analyzeArchitectureIntent(index);
  return { index, intent, files, symbols, groups, owners, links, incoming, declarations };
}

export type Graph = ReturnType<typeof graphOf>;
export const pageSize = 48;

export function project(
  graph: Graph,
  focus: Group | undefined,
  page: number,
  flow: FlowDirection = "depends",
) {
  const all = focus
    ? focus.files.map((file) => ({ key: file.id, group: focus, file }))
    : [...graph.groups.values()].map((group) => ({ key: group.key, group }));
  const nodes: Node[] = all.slice(page * pageSize, (page + 1) * pageSize);
  const visible = new Set(nodes.map((n) => n.key));
  const bundles = new Map<string, Bundle>();
  const keyFor = (file: IndexedModule) => (focus ? file.id : graph.owners.get(file.id)?.key);
  for (const link of graph.links) {
    if (!link.to) continue;
    const importer = keyFor(link.from),
      provider = keyFor(link.to);
    const from = flow === "provides" ? provider : importer;
    const to = flow === "provides" ? importer : provider;
    if (!from || !to || from === to || !visible.has(from) || !visible.has(to)) continue;
    const key = JSON.stringify([from, to]);
    const bundle = bundles.get(key) ?? { from, to, links: [] };
    bundle.links.push(link);
    bundles.set(key, bundle);
  }
  return { nodes, bundles: [...bundles.values()] };
}

export type Projection = ReturnType<typeof project>;
export type Point = { x: number; y: number };
export type Box = Point & { height: number };
export const width = 256;
export const portraitWidth = 96;
export const maxRows = 5;

function height(node: Node) {
  const count = node.file ? node.file.symbols.length : node.group.files.length;
  return 118 + 30 * Math.max(1, Math.min(maxRows, count));
}

// Work only on the bounded visible graph. A cycle stays in a shared column.
export function layout({ nodes, bundles }: Projection, vertical = false) {
  const ranks = new Map<string, number>();
  for (let rank = 0; rank < 4; rank++) {
    const ready = nodes.filter(
      (n) => !ranks.has(n.key) && bundles.every((b) => b.from !== n.key || ranks.has(b.to)),
    );
    if (!ready.length) break;
    for (const node of ready) ranks.set(node.key, rank);
  }
  const last = Math.max(0, ...ranks.values());
  const columns: Node[][] = [];
  for (const node of nodes) {
    const col = last - (ranks.get(node.key) ?? last);
    columns[col] ??= [];
    columns[col].push(node);
  }
  const boxes = new Map<string, Box>();
  const reach = (node: Node) =>
    Math.min(
      last,
      ...bundles.filter((b) => b.from === node.key).map((b) => ranks.get(b.to) ?? last),
    );
  let column = 0;
  for (const items of columns) {
    items.sort((a, b) => reach(a) - reach(b) || height(b) - height(a));
    for (let i = 0; i < items.length; i += 4) {
      const stack = items.slice(i, i + 4);
      const size = (node: Node) => (vertical ? 158 : height(node));
      const gap = vertical ? 16 : stack.length === 2 ? 86 : 42;
      let y = -(stack.reduce((h, n) => h + size(n), 0) + gap * (stack.length - 1)) / 2;
      for (const node of stack) {
        boxes.set(node.key, {
          x: column * ((vertical ? portraitWidth : width) + 132),
          y,
          height: size(node),
        });
        y += size(node) + gap;
      }
      column++;
    }
  }
  return boxes;
}
