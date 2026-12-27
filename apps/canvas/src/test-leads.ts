import type { IndexedModule } from "@codemap/air";

// Order candidates using symbol references only. An import alone never counts as execution.
export function testLeads(
  files: readonly Pick<IndexedModule, "path" | "references">[],
  entry: string,
  participants: ReadonlySet<string>,
) {
  const direct: string[] = [];
  const related: string[] = [];
  const other: string[] = [];
  for (const file of files) {
    if (!/\.(test|spec)\.ts$/.test(file.path)) continue;
    let participant = false;
    let referencesEntry = false;
    for (const { target } of file.references) {
      if (target === entry) {
        referencesEntry = true;
        break;
      }
      if (participants.has(target)) participant = true;
    }
    if (referencesEntry) direct.push(file.path);
    else if (participant) related.push(file.path);
    else other.push(file.path);
  }
  return { direct, related, other };
}
