import type {
  FeatureEvolution,
  FeatureEvolutionFolder,
  FeatureEvolutionModule,
  FolderBoundary,
  LogicDiagram,
  LogicEdge,
  LogicNode,
} from "@codemap/air";
import type { Box, Graph } from "./graph.js";

export interface PlacedLogicNode {
  readonly node: LogicNode;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface RoutedLogicEdge {
  readonly edge: LogicEdge;
  readonly d: string;
  readonly arrowX: number;
  readonly arrowY: number;
  readonly arrowDir: "down" | "left" | "right";
  readonly labelX: number;
  readonly labelY: number;
}

export interface LogicLayout {
  readonly nodes: readonly PlacedLogicNode[];
  readonly edges: readonly RoutedLogicEdge[];
  readonly bounds: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
}

function sizeOf(node: LogicNode) {
  switch (node.kind) {
    case "start":
    case "return":
    case "throw":
      return { width: 244, height: 56 };
    case "decision":
      return { width: 248, height: 78 };
    default:
      return { width: 252, height: 64 };
  }
}

export function layoutLogicDiagram(diagram: LogicDiagram): LogicLayout {
  if (!diagram.nodes.length) {
    return { nodes: [], edges: [], bounds: { x: 0, y: 0, w: 300, h: 200 } };
  }

  const byId = new Map(diagram.nodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, LogicEdge[]>();
  const incomingCount = new Map<string, number>();
  for (const node of diagram.nodes) {
    outgoing.set(node.id, []);
    incomingCount.set(node.id, 0);
  }
  for (const edge of diagram.edges) {
    if (edge.kind === "loop") continue;
    outgoing.get(edge.from)?.push(edge);
    incomingCount.set(edge.to, (incomingCount.get(edge.to) ?? 0) + 1);
  }

  // Assign topological rows (longest path from start, ignoring loop back-edges).
  const row = new Map<string, number>();
  const startId = diagram.nodes[0]?.id ?? "";
  row.set(startId, 0);
  const inDegree = new Map(incomingCount);
  const queue = diagram.nodes.filter((n) => (inDegree.get(n.id) ?? 0) === 0).map((n) => n.id);
  if (!queue.includes(startId)) queue.unshift(startId);

  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (!id) continue;
    const baseRow = row.get(id) ?? 0;
    for (const edge of outgoing.get(id) ?? []) {
      const nextRow = Math.max(row.get(edge.to) ?? 0, baseRow + 1);
      row.set(edge.to, nextRow);
      const remaining = (inDegree.get(edge.to) ?? 1) - 1;
      inDegree.set(edge.to, remaining);
      if (remaining <= 0) queue.push(edge.to);
    }
  }
  // Ensure any unreachable/cyclic nodes still receive a deterministic row.
  let maxRow = 0;
  for (const r of row.values()) maxRow = Math.max(maxRow, r);
  for (const node of diagram.nodes) {
    if (!row.has(node.id)) {
      maxRow++;
      row.set(node.id, maxRow);
    }
  }

  // Assign horizontal columns: main spine stays on col 0; guard-clause exits and side branches fan right/left.
  const col = new Map<string, number>([[startId, 0]]);
  const occupied = new Set<string>([`0:0`]);
  function claim(r: number, preferred: number) {
    const offsets = [0, 1, -1, 2, -2, 3, -3, 4, -4];
    for (const delta of offsets) {
      const c = preferred + delta;
      const cell = `${r}:${c}`;
      if (!occupied.has(cell)) {
        occupied.add(cell);
        return c;
      }
    }
    let c = preferred + 5;
    while (occupied.has(`${r}:${c}`)) c++;
    occupied.add(`${r}:${c}`);
    return c;
  }

  const ordered = [...diagram.nodes].sort((a, b) => (row.get(a.id) ?? 0) - (row.get(b.id) ?? 0));
  for (const node of ordered) {
    const r = row.get(node.id) ?? 0;
    let c = col.get(node.id);
    if (c === undefined) {
      c = claim(r, 0);
      col.set(node.id, c);
    }
    const edges = outgoing.get(node.id) ?? [];
    if (edges.length === 1) {
      const next = edges[0]?.to;
      if (next && !col.has(next)) {
        const nextRow = row.get(next) ?? r + 1;
        const nextNode = byId.get(next);
        const pref = nextNode && nextNode.guards.length === 0 ? 0 : c;
        col.set(next, claim(nextRow, pref));
      }
    } else if (edges.length > 1) {
      // Put the continuation ("No" / "Done" / non-terminal) down the spine, early exits / "Yes" / "Catch" to the side.
      const sorted = [...edges].sort((a, b) => {
        const score = (e: LogicEdge) => {
          const target = byId.get(e.to);
          if (e.label === "No" || e.label === "Done") return 0;
          if (e.label === "Catch") return 3;
          if (target?.kind === "return" || target?.kind === "throw") return 2;
          return 1;
        };
        return score(a) - score(b);
      });
      sorted.forEach((edge, idx) => {
        if (col.has(edge.to)) return;
        const targetRow = row.get(edge.to) ?? r + 1;
        const shift = idx === 0 ? 0 : idx % 2 === 1 ? Math.ceil(idx / 2) : -Math.ceil(idx / 2);
        col.set(edge.to, claim(targetRow, c + shift));
      });
    }
  }

  // Convert (row, col) grid into exact pixel coordinates.
  const colPitch = 308;
  const rowGap = 54;
  const rowHeights = new Map<number, number>();
  for (const node of diagram.nodes) {
    const r = row.get(node.id) ?? 0;
    const h = sizeOf(node).height;
    rowHeights.set(r, Math.max(rowHeights.get(r) ?? 0, h));
  }
  const rowTop = new Map<number, number>();
  let yCursor = 0;
  for (let r = 0; r <= maxRow; r++) {
    rowTop.set(r, yCursor);
    yCursor += (rowHeights.get(r) ?? 64) + rowGap;
  }

  const placedMap = new Map<string, PlacedLogicNode>();
  const placed: PlacedLogicNode[] = [];
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;

  for (const node of diagram.nodes) {
    const r = row.get(node.id) ?? 0;
    const c = col.get(node.id) ?? 0;
    const { width, height } = sizeOf(node);
    const centerX = c * colPitch;
    const x = centerX - width / 2;
    const y = (rowTop.get(r) ?? 0) + ((rowHeights.get(r) ?? height) - height) / 2;
    const item: PlacedLogicNode = { node, x, y, width, height };
    placed.push(item);
    placedMap.set(node.id, item);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + width);
    maxY = Math.max(maxY, y + height);
  }

  // Route clean SVG paths between placed logic nodes.
  const routed: RoutedLogicEdge[] = [];
  let loopTrack = 0;
  for (const edge of diagram.edges) {
    const from = placedMap.get(edge.from);
    const to = placedMap.get(edge.to);
    if (!from || !to) continue;

    if (edge.kind === "loop") {
      loopTrack++;
      const gutterX = minX - 46 - (loopTrack - 1) * 28;
      const sx = from.x;
      const sy = from.y + from.height / 2;
      const ex = to.x;
      const ey = to.y + to.height / 2;
      const d = `M${sx} ${sy} H${gutterX + 12} Q${gutterX} ${sy} ${gutterX} ${sy - 12} V${ey + 12} Q${gutterX} ${ey} ${gutterX + 12} ${ey} H${ex - 8}`;
      routed.push({
        edge,
        d,
        arrowX: ex,
        arrowY: ey,
        arrowDir: "right",
        labelX: gutterX,
        labelY: (sy + ey) / 2,
      });
      minX = Math.min(minX, gutterX - 28);
      continue;
    }

    const fromCx = from.x + from.width / 2;
    const toCx = to.x + to.width / 2;
    const sy = from.y + from.height;
    const ey = to.y;

    if (Math.abs(fromCx - toCx) < 4) {
      const d = `M${fromCx} ${sy} V${ey - 8}`;
      routed.push({
        edge,
        d,
        arrowX: toCx,
        arrowY: ey,
        arrowDir: "down",
        labelX: fromCx,
        labelY: (sy + ey) / 2,
      });
    } else if (from.node.kind === "decision" && ey > from.y) {
      const goingRight = toCx > fromCx;
      const sx = goingRight ? from.x + from.width : from.x;
      const sideY = from.y + from.height / 2;
      const r = 12;
      const dir = goingRight ? 1 : -1;
      const d = `M${sx} ${sideY} H${toCx - dir * r} Q${toCx} ${sideY} ${toCx} ${sideY + r} V${ey - 8}`;
      routed.push({
        edge,
        d,
        arrowX: toCx,
        arrowY: ey,
        arrowDir: "down",
        labelX: (sx + toCx) / 2,
        labelY: sideY - 12,
      });
    } else {
      const midY = sy + Math.min(24, Math.max(14, (ey - sy) / 2));
      const dir = toCx > fromCx ? 1 : -1;
      const r = Math.min(10, Math.abs(toCx - fromCx) / 2);
      const d = `M${fromCx} ${sy} V${midY - r} Q${fromCx} ${midY} ${fromCx + dir * r} ${midY} H${toCx - dir * r} Q${toCx} ${midY} ${toCx} ${midY + r} V${ey - 8}`;
      routed.push({
        edge,
        d,
        arrowX: toCx,
        arrowY: ey,
        arrowDir: "down",
        labelX: (fromCx + toCx) / 2,
        labelY: midY - 11,
      });
    }
  }

  return {
    nodes: placed,
    edges: routed,
    bounds: {
      x: Number.isFinite(minX) ? minX : 0,
      y: Number.isFinite(minY) ? minY : 0,
      w: Number.isFinite(maxX - minX) ? Math.max(260, maxX - minX) : 300,
      h: Number.isFinite(maxY - minY) ? Math.max(180, maxY - minY) : 200,
    },
  };
}

export interface WorldRegion {
  readonly folderPath: string;
  readonly label: string;
  readonly parentFolder: string | null;
  readonly groupKey: string;
  readonly groupName: string;
  readonly boundary: FolderBoundary | undefined;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly files: readonly {
    readonly id: string;
    readonly path: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }[];
}

export interface WorldParentFrame {
  readonly path: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Lays out the entire codebase on one continuous spatial world map:
 * every physical directory is a labeled Folder Boundary holding all of its files,
 * grouped visually inside top-level parent folders (e.g. packages/, apps/).
 */
export function layoutWorldRegions(graph: Graph): {
  readonly regions: readonly WorldRegion[];
  readonly parentFrames: readonly WorldParentFrame[];
  readonly fileBoxes: ReadonlyMap<string, Box & { width: number }>;
  readonly bounds: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
} {
  const folderPaths = graph.folders.folderOrder;
  const fileW = 204;
  const fileH = 44;
  const gapX = 12;
  const gapY = 10;
  const padX = 18;
  const headerH = 54;
  const padBottom = 18;
  const regionGap = 52;

  // Group folders by top-level parent directory so packages/* and apps/* stay together.
  const topBucket = (folderPath: string) => {
    const slash = folderPath.indexOf("/");
    return slash > 0 ? folderPath.slice(0, slash) : null;
  };
  const orderedFolders = [...folderPaths].sort((a, b) => {
    const pa = topBucket(a) ?? "~";
    const pb = topBucket(b) ?? "~";
    return pa.localeCompare(pb) || a.localeCompare(b);
  });

  // Pack folders in rows grouped by parent bucket so parent frames never overlap!
  const bucketMap = new Map<string, string[]>();
  for (const fp of orderedFolders) {
    const bucket = topBucket(fp) ?? `root:${fp}`;
    const list = bucketMap.get(bucket) ?? [];
    list.push(fp);
    bucketMap.set(bucket, list);
  }

  const regions: WorldRegion[] = [];
  const parentFrames: WorldParentFrame[] = [];
  const fileBoxes = new Map<string, Box & { width: number }>();
  let yCursor = 0;
  let maxX = 0;
  let maxY = 0;

  for (const [bucketKey, foldersInBucket] of bucketMap) {
    const isParentFrame = !bucketKey.startsWith("root:") && foldersInBucket.length >= 2;
    const framePadX = isParentFrame ? 24 : 0;
    const framePadTop = isParentFrame ? 44 : 0;
    const framePadBottom = isParentFrame ? 22 : 0;

    let xCursor = framePadX;
    let rowMaxH = 0;
    const rowTopY = yCursor + framePadTop;
    let bucketRight = 0;

    for (const fp of foldersInBucket) {
      const boundary = graph.folders.folders[fp];
      const memberIds = boundary?.modules ?? [];
      const memberFiles = memberIds
        .map((id) => graph.files.get(id))
        .filter((f): f is NonNullable<typeof f> => f !== undefined)
        .sort(
          (a, b) =>
            (graph.intent.modules[b.id]?.importance ?? 0) -
              (graph.intent.modules[a.id]?.importance ?? 0) || a.path.localeCompare(b.path),
        );
      const firstFile = memberFiles[0];
      const ownerGroup = firstFile ? graph.owners.get(firstFile.id) : undefined;
      const innerCols = Math.max(1, Math.min(3, Math.ceil(Math.sqrt(memberFiles.length))));
      const innerRows = Math.max(1, Math.ceil(memberFiles.length / innerCols));
      const width = padX * 2 + innerCols * fileW + (innerCols - 1) * gapX;
      const height = headerH + innerRows * fileH + (innerRows - 1) * gapY + padBottom;

      const rx = xCursor;
      const ry = rowTopY;
      const files = memberFiles.map((file, idx) => {
        const fc = idx % innerCols;
        const fr = Math.floor(idx / innerCols);
        const fx = rx + padX + fc * (fileW + gapX);
        const fy = ry + headerH + fr * (fileH + gapY);
        fileBoxes.set(file.id, { x: fx, y: fy, height: fileH, width: fileW });
        return { id: file.id, path: file.path, x: fx, y: fy, width: fileW, height: fileH };
      });
      regions.push({
        folderPath: fp,
        label: fp === "." ? graph.index.repository : `${fp}/`,
        parentFolder: topBucket(fp),
        groupKey: ownerGroup?.key ?? fp,
        groupName: ownerGroup?.name ?? boundary?.name ?? fp,
        boundary,
        x: rx,
        y: ry,
        width,
        height,
        files,
      });

      rowMaxH = Math.max(rowMaxH, height);
      bucketRight = Math.max(bucketRight, rx + width);
      xCursor += width + regionGap;
    }

    if (isParentFrame) {
      const frameW = bucketRight + framePadX;
      const frameH = framePadTop + rowMaxH + framePadBottom;
      parentFrames.push({
        path: bucketKey,
        label: `${bucketKey}/`,
        x: 0,
        y: yCursor,
        width: frameW,
        height: frameH,
      });
      maxX = Math.max(maxX, frameW);
      maxY = Math.max(maxY, yCursor + frameH);
      yCursor += frameH + regionGap;
    } else {
      maxX = Math.max(maxX, bucketRight);
      maxY = Math.max(maxY, rowTopY + rowMaxH);
      yCursor = rowTopY + rowMaxH + regionGap;
    }
  }

  return {
    regions,
    parentFrames,
    fileBoxes,
    bounds: { x: 0, y: 0, w: Math.max(400, maxX), h: Math.max(300, maxY) },
  };
}

export interface PlacedEvolutionModule {
  readonly mod: FeatureEvolutionModule;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface PlacedEvolutionLane {
  readonly folder: FeatureEvolutionFolder;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface PlacedEvolutionColumn {
  readonly layer: number;
  readonly label: string;
  readonly isFinal: boolean;
  readonly x: number;
  readonly y: number;
  readonly w: number;
}

export interface FeatureEvolutionLayout {
  readonly columns: readonly PlacedEvolutionColumn[];
  readonly lanes: readonly PlacedEvolutionLane[];
  readonly modules: readonly PlacedEvolutionModule[];
  readonly byId: ReadonlyMap<string, PlacedEvolutionModule>;
  readonly bannerY: number;
  readonly bounds: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
}

/**
 * Lays out a cumulative Feature Evolution as a guaranteed non-overlapping
 * Folder-Swimlane x Evolution-Layer matrix:
 * - X-axis (left -> right): Foundations (layer 0) -> Evolution layers -> Final Feature (maxLayer).
 * - Y-axis (horizontal bands): Physical Folder Boundaries showing where imports originate.
 */
export function layoutFeatureEvolution(evolution: FeatureEvolution): FeatureEvolutionLayout {
  const cardW = 284;
  const cardH = 152;
  const colGap = 114;
  const rowGap = 24;
  const lanePadX = 24;
  const laneHeaderH = 44;
  const lanePadBottom = 22;
  const laneGap = 28;
  const colHeaderH = 38;
  const bannerH = 88;
  const bannerGap = 20;

  const colCount = Math.max(1, evolution.maxLayer + 1);
  const totalLaneW = lanePadX * 2 + colCount * cardW + (colCount - 1) * colGap;

  const columns: PlacedEvolutionColumn[] = [];
  const colHeaderY = bannerH + bannerGap;
  for (let layer = 0; layer < colCount; layer++) {
    const isFinal = layer === evolution.maxLayer;
    const label =
      colCount === 1
        ? "★ Final Feature"
        : isFinal
          ? "★ Final Feature"
          : layer === 0
            ? "1. Foundations"
            : `${layer + 1}. Evolution`;
    columns.push({
      layer,
      label,
      isFinal,
      x: lanePadX + layer * (cardW + colGap),
      y: colHeaderY,
      w: cardW,
    });
  }

  // Group modules by (folder, layer).
  const cells = new Map<string, FeatureEvolutionModule[]>();
  for (const mod of evolution.modules) {
    const key = `${mod.folder}\0${mod.layer}`;
    const list = cells.get(key) ?? [];
    list.push(mod);
    cells.set(key, list);
  }

  const lanes: PlacedEvolutionLane[] = [];
  const modules: PlacedEvolutionModule[] = [];
  const byId = new Map<string, PlacedEvolutionModule>();
  let yCursor = colHeaderY + colHeaderH + 10;

  for (const folder of evolution.folders) {
    let maxInCell = 1;
    for (let layer = 0; layer < colCount; layer++) {
      const count = cells.get(`${folder.path}\0${layer}`)?.length ?? 0;
      maxInCell = Math.max(maxInCell, count);
    }
    const laneH =
      laneHeaderH + maxInCell * cardH + Math.max(0, maxInCell - 1) * rowGap + lanePadBottom;
    const laneY = yCursor;
    lanes.push({ folder, x: 0, y: laneY, w: totalLaneW, h: laneH });

    const contentH = laneH - laneHeaderH - lanePadBottom;
    for (let layer = 0; layer < colCount; layer++) {
      const list = cells.get(`${folder.path}\0${layer}`) ?? [];
      if (!list.length) continue;
      const stackH = list.length * cardH + (list.length - 1) * rowGap;
      let cy = laneY + laneHeaderH + (contentH - stackH) / 2;
      const cx = lanePadX + layer * (cardW + colGap);
      for (const mod of list) {
        const placed: PlacedEvolutionModule = { mod, x: cx, y: cy, w: cardW, h: cardH };
        modules.push(placed);
        byId.set(mod.moduleId, placed);
        cy += cardH + rowGap;
      }
    }

    yCursor += laneH + laneGap;
  }

  const totalH = Math.max(320, yCursor - laneGap + 24);
  return {
    columns,
    lanes,
    modules,
    byId,
    bannerY: 0,
    bounds: {
      x: 0,
      y: 0,
      w: Math.max(580, totalLaneW),
      h: totalH,
    },
  };
}
