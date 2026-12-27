import {
  type ArchitectureIntent,
  analyzeArchitectureIntent,
  analyzeFolderBoundaries,
  type CohesionGrade,
  directoryOf,
  type FolderAnalysis,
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
    const segments = file.path.split("/");
    const fallbackGroup =
      segments.length >= 3 &&
      /^(src|app|lib|server|client|web|api|packages|apps)$/i.test(segments[0] ?? "")
        ? `${segments[0]}/${segments[1]}`
        : segments.length >= 2
          ? segments[0]
          : ".";
    const key = directory || fallbackGroup || ".";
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
  const folders: FolderAnalysis = analyzeFolderBoundaries(index, intent);
  return { index, intent, folders, files, symbols, groups, owners, links, incoming, declarations };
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

function height(node: Node, rowCap = maxRows) {
  const count = node.file ? node.file.symbols.length : node.group.files.length;
  return 118 + 30 * Math.max(1, Math.min(rowCap, count));
}

// Work only on the bounded visible graph. A cycle stays in a shared column.
export function layout({ nodes, bundles }: Projection, vertical = false) {
  const rowCap = !nodes[0]?.file && nodes.length > 10 ? 2 : maxRows;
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
    items.sort((a, b) => reach(a) - reach(b) || height(b, rowCap) - height(a, rowCap));
    for (let i = 0; i < items.length; i += 4) {
      const stack = items.slice(i, i + 4);
      const size = (node: Node) => (vertical ? 158 : height(node, rowCap));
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

export interface FolderFrame {
  readonly id: string;
  readonly path: string;
  readonly label: string;
  readonly memberKeys: readonly string[];
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fileCount: number;
  readonly cohesionLabel: string;
  readonly cohesionGrade: CohesionGrade;
  readonly misplacedCount: number;
  readonly clusters: number;
  readonly incomingLinks: number;
  readonly outgoingLinks: number;
}

export function folderOfNode(node: Node): string | undefined {
  if (node.file) return directoryOf(node.file.path);
  const key = node.group.key;
  const slash = key.indexOf("/");
  return slash > 0 ? key.slice(0, slash) : undefined;
}

export function computeFolderFrames(
  boxes: ReadonlyMap<string, Box>,
  nodes: readonly Node[],
  graph: Graph,
  vertical = false,
): FolderFrame[] {
  const byFolder = new Map<string, Node[]>();
  for (const node of nodes) {
    const folder = folderOfNode(node);
    if (!folder) continue;
    const list = byFolder.get(folder) ?? [];
    list.push(node);
    byFolder.set(folder, list);
  }

  const cardW = vertical ? portraitWidth : width;
  const padX = 24;
  const padTop = 52;
  const padBottom = 22;
  const frames: FolderFrame[] = [];
  const isFileLevel = !!nodes[0]?.file;

  for (const [folderPath, members] of byFolder) {
    // At world level, draw parent folder boundaries when a folder groups multiple packages
    // or clearly establishes a parent territory (e.g. packages/, apps/).
    if (!isFileLevel && members.length < 2) continue;
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    const memberKeys: string[] = [];
    for (const node of members) {
      const box = boxes.get(node.key);
      if (!box) continue;
      memberKeys.push(node.key);
      const x = vertical ? box.y : box.x;
      const y = vertical ? box.x : box.y;
      const w = vertical ? box.height : cardW;
      const h = vertical ? portraitWidth : box.height;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w);
      maxY = Math.max(maxY, y + h);
    }
    if (!memberKeys.length || !Number.isFinite(minX)) continue;

    if (isFileLevel) {
      const info = graph.folders.folders[folderPath];
      frames.push({
        id: `folder:${folderPath}`,
        path: folderPath,
        label: `${folderPath}/`,
        memberKeys,
        x: minX - padX,
        y: minY - padTop,
        width: maxX - minX + padX * 2,
        height: maxY - minY + padTop + padBottom,
        fileCount: info?.modules.length ?? memberKeys.length,
        cohesionLabel: info?.cohesionLabel ?? "Standalone",
        cohesionGrade: info?.cohesionGrade ?? "isolated",
        misplacedCount: info?.misplaced.length ?? 0,
        clusters: info?.clusters ?? 1,
        incomingLinks: info?.incomingLinks ?? 0,
        outgoingLinks: info?.outgoingLinks ?? 0,
      });
    } else {
      // Aggregate metrics across all directories nested under this parent folder (e.g. packages/, apps/).
      const subFolders = Object.values(graph.folders.folders).filter(
        (f) => f.path === folderPath || f.path.startsWith(`${folderPath}/`),
      );
      let fileCount = 0;
      let internalLinks = 0;
      let incomingLinks = 0;
      let outgoingLinks = 0;
      let misplacedCount = 0;
      for (const sf of subFolders) {
        fileCount += sf.modules.length;
        internalLinks += sf.internalLinks;
        incomingLinks += sf.incomingLinks;
        outgoingLinks += sf.outgoingLinks;
        misplacedCount += sf.misplaced.length;
      }
      const total = internalLinks + incomingLinks + outgoingLinks;
      const pct = total > 0 ? Math.round((internalLinks / total) * 100) : null;
      const cohesionGrade: CohesionGrade =
        pct === null ? "isolated" : pct >= 60 ? "high" : pct >= 30 ? "mixed" : "low";
      frames.push({
        id: `folder:${folderPath}`,
        path: folderPath,
        label: `${folderPath}/`,
        memberKeys,
        x: minX - padX,
        y: minY - padTop,
        width: maxX - minX + padX * 2,
        height: maxY - minY + padTop + padBottom,
        fileCount,
        cohesionLabel: pct === null ? "Standalone" : `${pct}% internal`,
        cohesionGrade,
        misplacedCount,
        clusters: subFolders.length,
        incomingLinks,
        outgoingLinks,
      });
    }
  }

  return frames;
}

/**
 * Lays out nodes grouped cleanly by their physical folder boundaries so folder frames
 * never overlap while preserving left-to-right directional supply flow.
 */
export function layoutWithFolders(
  projection: Projection,
  graph: Graph,
  vertical = false,
): { boxes: Map<string, Box>; frames: FolderFrame[] } {
  const { nodes, bundles } = projection;
  if (!nodes.length) return { boxes: new Map(), frames: [] };

  const isFileLevel = !!nodes[0]?.file;
  if (!isFileLevel) {
    // World level: keep topological flow columns, cluster sibling packages sharing a parent folder
    // together inside each column, and add extra vertical clearance at folder transitions.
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
    const reach = (node: Node) =>
      Math.min(
        last,
        ...bundles.filter((b) => b.from === node.key).map((b) => ranks.get(b.to) ?? last),
      );
    const boxes = new Map<string, Box>();
    let column = 0;
    const rowCap = nodes.length > 10 ? 2 : maxRows;
    for (const items of columns) {
      if (!items?.length) continue;
      items.sort(
        (a, b) =>
          (folderOfNode(a) ?? "~").localeCompare(folderOfNode(b) ?? "~") ||
          reach(a) - reach(b) ||
          height(b, rowCap) - height(a, rowCap),
      );
      for (let i = 0; i < items.length; i += 4) {
        const stack = items.slice(i, i + 4);
        const size = (node: Node) => (vertical ? 158 : height(node, rowCap));
        const baseGap = vertical ? 16 : stack.length === 2 ? 86 : 42;
        const gaps: number[] = [];
        for (let k = 0; k < stack.length - 1; k++) {
          const curF = stack[k] ? folderOfNode(stack[k] as Node) : undefined;
          const nextF = stack[k + 1] ? folderOfNode(stack[k + 1] as Node) : undefined;
          gaps.push(curF !== nextF ? baseGap + (vertical ? 28 : 66) : baseGap);
        }
        const totalH = stack.reduce((h, n) => h + size(n), 0) + gaps.reduce((a, b) => a + b, 0);
        let y = -totalH / 2;
        stack.forEach((node, idx) => {
          boxes.set(node.key, {
            x: column * ((vertical ? portraitWidth : width) + 152),
            y,
            height: size(node),
          });
          y += size(node) + (gaps[idx] ?? 0);
        });
        column++;
      }
    }
    return { boxes, frames: computeFolderFrames(boxes, nodes, graph, vertical) };
  }

  // Package / File level: partition files by actual directory path.
  const folderGroups = new Map<string, Node[]>();
  for (const node of nodes) {
    const dir = folderOfNode(node) ?? ".";
    const list = folderGroups.get(dir) ?? [];
    list.push(node);
    folderGroups.set(dir, list);
  }
  const folderKeys = [...folderGroups.keys()];
  if (folderKeys.length <= 1) {
    const boxes = layout(projection, vertical);
    return { boxes, frames: computeFolderFrames(boxes, nodes, graph, vertical) };
  }

  // Topologically rank folders by cross-folder bundles so supplying folders sit on the left.
  const nodeFolder = new Map(nodes.map((n) => [n.key, folderOfNode(n) ?? "."]));
  const folderEdges = new Set<string>();
  const folderOut = new Map<string, Set<string>>();
  for (const f of folderKeys) folderOut.set(f, new Set());
  for (const b of bundles) {
    const fa = nodeFolder.get(b.from);
    const fb = nodeFolder.get(b.to);
    if (!fa || !fb || fa === fb) continue;
    const pair = `${fa}\0${fb}`;
    if (folderEdges.has(pair)) continue;
    folderEdges.add(pair);
    folderOut.get(fa)?.add(fb);
  }

  const fRanks = new Map<string, number>();
  for (let rank = 0; rank < 4; rank++) {
    const ready = folderKeys.filter(
      (f) => !fRanks.has(f) && [...(folderOut.get(f) ?? [])].every((to) => fRanks.has(to)),
    );
    if (!ready.length) break;
    for (const f of ready) fRanks.set(f, rank);
  }
  const fLast = Math.max(0, ...fRanks.values());
  const orderedFolders = [...folderKeys].sort(
    (a, b) =>
      fLast - (fRanks.get(a) ?? fLast) - (fLast - (fRanks.get(b) ?? fLast)) || a.localeCompare(b),
  );

  const cardW = vertical ? portraitWidth : width;
  const boxes = new Map<string, Box>();
  const folderGapX = 164;
  let cursorX = 0;

  for (const fKey of orderedFolders) {
    const members = folderGroups.get(fKey) ?? [];
    const memberSet = new Set(members.map((m) => m.key));
    const internalBundles = bundles.filter((b) => memberSet.has(b.from) && memberSet.has(b.to));
    const subBoxes = layout({ nodes: members, bundles: internalBundles }, vertical);
    let minX = Infinity,
      maxX = -Infinity;
    for (const box of subBoxes.values()) {
      minX = Math.min(minX, box.x);
      maxX = Math.max(maxX, box.x + cardW);
    }
    const shiftX = Number.isFinite(minX) ? cursorX - minX : cursorX;
    for (const [key, box] of subBoxes) {
      boxes.set(key, { x: box.x + shiftX, y: box.y, height: box.height });
    }
    const zoneW = Number.isFinite(maxX - minX) ? maxX - minX : cardW;
    cursorX += zoneW + folderGapX;
  }

  return { boxes, frames: computeFolderFrames(boxes, nodes, graph, vertical) };
}
