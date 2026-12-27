# TypeScript project index v2

Run `pnpm build` followed by `pnpm --silent index codemap` from the workspace root. To select a different entry, append the path to a configuration such as `apps/cli/tsconfig.json`. The equivalent compiled command is `node apps/cli/dist/index.js --project codemap`. The process working directory defines the repository boundary even when the configuration lives in a subdirectory.

## Read a result

For the CodeMap CLI, find `apps/cli/src/index.ts` in `modules`. Select its `@codemap/typescript-analysis` dependency.

- The dependency's `target` points at the adapter entry module. The declaration range shows where the dependency originated.
- Its `TypeScriptProject` binding points at the class in `packages/typescript-analysis/src/project.ts`. An alias or re-export can lead to the same declaration through a different module.
- The entry module's `exports` associate public names with definitions. Inspect the corresponding export declaration for the source evidence. A star export can contribute several public names.
- Look for the same class ID in the CLI module's `references`. Each result locates a resolved identifier use. A reference alone says nothing about which code ran.

All ranges use zero-based UTF-16 offsets with an exclusive end. Apply `text.slice(start, end)` to the original module text in the captured revision. A binding range covers its local or exported name. The enclosing dependency range covers the complete statement including any original names. Each module names its owning configuration.

## Identity and uncertainty

[The AIR contract](../packages/air/src/project.ts) provides `moduleId` and `symbolId`. Treat the strings as opaque keys within a trusted workspace. Use a distinct, stable repository label for each checkout lineage. Always associate evidence with the revision.

| Entity     | Key and lifetime                                                                                                                                                                                                     |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Module     | Repository label and exact normalized relative path. Moving the file changes the ID                                                                                                                                  |
| Symbol     | Module ID and qualified declaration name. Edits, shifted offsets, new overloads and import aliases preserve the key. Renaming a definition changes it                                                                |
| Member     | Qualified by its owner. `Widget#open` denotes an instance member and `Widget.open` a static member. Interface and enum members use dot notation                                                                      |
| Dependency | Module ID and declaration start. Distinct within the snapshot, unsuitable for cross-revision matching                                                                                                                |
| Revision   | SHA-256 over the JSON entry config string followed by UTF-8 JSON `[path, text]` pairs sorted by path. This covers all captured candidates including configuration and files later excluded. It is independent of Git |

A null dependency target means no matching module in the captured program. A null export or binding target means no unique indexed definition was established. A binding can be unresolved even when its containing module is known. Only resolved identifier references are listed. A missing reference cannot establish that code is unused. No synthetic components are created for external libraries.

The index covers named top-level declarations, variable bindings, anonymous default declarations, identifier-named class, interface and enum members, overloads, static imports and re-exports. Local scopes participate in compiler lookup, which prevents a shadowing parameter from becoming a reference to an imported function. Function-local definitions, nested namespace contents, computed names, CommonJS calls, dynamic imports and runtime dispatch have no dedicated identities here. Results describe compiler bindings under the stated policy. They are not a semantic type check. Invalid or conflicting exports need independent compiler diagnostics.

## Capture and resolution

1. The [CLI](../apps/cli/src/read-selection.ts) captures UTF-8 TypeScript inputs (`.ts`, `.tsx`, `.mts`, `.cts`, including declaration files), `package.json`, optional root `codemap.json` and `tsconfig.json`, `tsconfig.*.json` or `*.tsconfig.json`. Dot entries, `node_modules`, `dist`, `build` and `coverage` are skipped before descent. Other symlinks or junctions cause failure. The CLI reads candidates before applying include and exclude rules.
   The [diagnostics policy](diagnostics.md) participates in the revision. Only diagnostic requests interpret its rules.
2. [Configuration loading](../packages/typescript-analysis/src/configuration.ts) follows captured local extensions and project references. Supported include and exclude patterns use Node's POSIX glob matcher, with directory names expanded recursively. Complex wildcard semantics can differ from tsc. Missing projects, circular references, ambiguous packages and invalid configuration fail the request.
3. The [compiler adapter](../packages/typescript-analysis/src/project-program.ts) starts with configured roots, then follows static module declarations using an iterative worklist. A file excluded from discovery can still be imported. Referenced projects supply their own module resolution settings. Imports of an otherwise unowned source inherit the first discovering project's settings. Prefer explicit, nonoverlapping ownership for shared code.
4. Each named package beside a participating configuration is visible through a virtual package lookup. The compiler applies paths and export conditions. Declared build outputs under an outDir can map back to source. Installed dependencies, plugins, actual build outputs, external type libraries and out-of-root files are unavailable. This is a source model of the referenced workspace. It cannot verify installed package versions, dependency permissions or runtime loading.
5. A [single checker](../packages/typescript-analysis/src/symbols.ts) links identifiers and aliases across the registered definitions. Shared program options come from the entry configuration. Incompatible global or module environments should be indexed separately. File resolution and symbol resolution are independent so side-effect imports can retain a target even for a script.

## Refresh and limits

```ts
import { TypeScriptProject } from "@codemap/typescript-analysis";

const project = new TypeScriptProject("sample");
const files = new Map([
  ["tsconfig.json", "{}"],
  ["app.ts", "import { run } from './job.js'; run();"],
]);
const before = project.index(files);
files.set("job.ts", "export function run() {}");
const after = project.index(files);
```

The [indexer](../packages/typescript-analysis/src/project.ts) owns the last successful set of syntax trees. Reuse the instance across complete input maps. Metadata changes invalidate the cache. Source changes reparse changed text and retain eligible unchanged trees. Each refresh recomputes resolution and semantic links, including previously unsuccessful lookups. The CLI starts fresh each run. There is no daemon or persistent cache.

Captures are bounded to 10,000 inputs and 64 MiB. The CLI also caps traversal at 100,000 entries and 64 nested directory levels. At most 256 configurations participate in the reference graph. A syntax or input failure yields no index. The synchronous API accepts an optional AbortSignal and checks it between files and phases. It cannot interrupt an ongoing compiler call or process an event-loop timer while blocked.

Use a trusted, stable checkout. Capture is not an atomic filesystem snapshot. File count and byte limits do not bound every compiler workload or the serialized output. The CLI materializes the result in memory. File names, import specifiers and symbol names can contain sensitive information. See [ADR 0002](decisions/0002-project-index.md) for isolation and identity trade-offs.
