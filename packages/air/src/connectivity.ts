export type Neighbors = ReadonlyMap<string, ReadonlySet<string>>;

// Iterative Kosaraju traversal avoids exhausting the call stack on deep import chains.
export function stronglyConnected(outgoing: Neighbors, incoming: Neighbors) {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const start of outgoing.keys()) {
    if (seen.has(start)) continue;
    const stack = [{ id: start, exit: false }];
    while (stack.length) {
      const frame = stack.pop();
      if (!frame) break;
      const { id, exit } = frame;
      if (exit) {
        order.push(id);
        continue;
      }
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push({ id, exit: true });
      for (const next of outgoing.get(id) ?? [])
        if (!seen.has(next)) stack.push({ id: next, exit: false });
    }
  }
  return components(order.reverse(), (id) => incoming.get(id) ?? []);
}

export function components(nodes: string[], neighbors: (id: string) => Iterable<string>) {
  const remaining = new Set(nodes);
  const result: string[][] = [];
  for (const start of nodes) {
    if (!remaining.delete(start)) continue;
    const group = [start];
    for (const id of group)
      for (const next of neighbors(id)) if (remaining.delete(next)) group.push(next);
    result.push(group);
  }
  return result;
}
