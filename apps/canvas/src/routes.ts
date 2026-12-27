import { type Box, type Bundle, width as defaultWidth } from "./graph.js";

function rounded(points: number[][]) {
  const [first, ...rest] = points;
  if (!first) return "";
  let path = `M${first.join(" ")}`;
  let prev = first;
  for (const [i, point] of rest.entries()) {
    const next = rest[i + 1];
    if (!next) return `${path} L${point.join(" ")}`;
    const toward = (other: number[]) =>
      point
        .map((v, j) => {
          const delta = (other[j] ?? v) - v;
          return v + Math.sign(delta) * Math.min(16, Math.abs(delta) / 2);
        })
        .join(" ");
    path += ` L${toward(prev)} Q${point.join(" ")} ${toward(next)}`;
    prev = point;
  }
  return path;
}

export function routes<Edge extends Pick<Bundle, "from" | "to">>(
  boxes: Map<string, Box>,
  bundles: Edge[],
  width = defaultWidth,
) {
  const top = Math.min(...[...boxes.values()].map((b) => b.y));
  const bottom = Math.max(...[...boxes.values()].map((b) => b.y + b.height));
  function ports(side: "from" | "to") {
    const opposite = side === "from" ? "to" : "from";
    const adjacent = new Map<string, Edge[]>();
    for (const bundle of bundles) {
      const key = bundle[side];
      const neighbors = adjacent.get(key) ?? [];
      neighbors.push(bundle);
      adjacent.set(key, neighbors);
    }
    const offsets = new Map<Edge, number>();
    for (const [key, neighbors] of adjacent) {
      const box = boxes.get(key);
      if (!box) continue;
      neighbors.sort((a, b) => (boxes.get(a[opposite])?.y ?? 0) - (boxes.get(b[opposite])?.y ?? 0));
      for (const [i, bundle] of neighbors.entries()) {
        offsets.set(bundle, box.y + (box.height * (i + 1)) / (neighbors.length + 1));
      }
    }
    return offsets;
  }
  const outgoing = ports("from");
  const incoming = ports("to");
  let above = 0,
    below = 0;
  const lanes = new Map<number, number>();
  function lane(edge: number) {
    const index = lanes.get(edge) ?? 0;
    lanes.set(edge, index + 1);
    return 22 + (index % 5) * 10;
  }
  return bundles.flatMap((bundle) => {
    const a = boxes.get(bundle.from),
      b = boxes.get(bundle.to);
    if (!a || !b) return [];
    const same = a.x === b.x;
    const dir = same ? (b.y > a.y ? 1 : -1) : b.x < a.x ? -1 : 1;
    const sx = a.x + (dir > 0 ? width : 0),
      ex = b.x + (dir > 0 !== same ? 0 : width);
    const sy = outgoing.get(bundle),
      ey = incoming.get(bundle);
    if (sy === undefined || ey === undefined) return [];
    const dx = (ex - sx) / 2;
    let d = `M${sx} ${sy} C${sx + dx * 1.35} ${sy} ${ex - dx * 1.35} ${ey} ${ex} ${ey}`;
    let label = { x: sx + dx, y: (sy + ey) / 2 };
    if (same) {
      const x = sx + dir * lane(sx);
      d = rounded([
        [sx, sy],
        [x, sy],
        [x, ey],
        [ex, ey],
      ]);
      label.x = x;
    } else if (Math.abs(a.x - b.x) > width + 150) {
      const row = sy + ey <= 0 ? top - 28 - 25 * above++ : bottom + 28 + 25 * below++;
      const start = sx + dir * lane(sx),
        end = ex - dir * lane(ex);
      d = rounded([
        [sx, sy],
        [start, sy],
        [start, row],
        [end, row],
        [end, ey],
        [ex, ey],
      ]);
      label = { x: sx + dx, y: row };
    }
    return [{ bundle, d, sx, sy, ex, ey, dir: same ? -dir : dir, label }];
  });
}
