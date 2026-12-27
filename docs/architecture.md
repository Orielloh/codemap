# Architecture and evidence

An engineer should be able to follow a path on a map to the statements that justify it, propose a change, then see which parts of that proposal survived independent verification. The link between architecture, behavior and source must work both ways. An agent can explain or propose a connection. Only appropriate evidence can establish one.

## Current implementation

Two index contracts support revision-bound analysis. [Project index v2](project-index.md) resolves modules, symbols, aliases and identifier references across TypeScript projects. The selected-file contract below remains available for isolated declarations. [ADR 0002](decisions/0002-project-index.md) explains the version boundary and identity rules.

[Static functionality tracing](functionality.md) adds an optional query over the same compilation. The TypeScript adapter extracts operations and symbol links. AIR bounds traversal and calculates input slices. The canvas projects call sites over the current layout and coordinates logic and source through one selected operation. [ADR 0004](decisions/0004-static-functionality.md) explains the limits.

[Architectural diagnostics](diagnostics.md) combines the project index with optional declarations and forward traces. The TypeScript adapter validates policy and groups matching syntax. AIR evaluates graph structure, checks boundary rules and builds the contribution report. The CLI emits that report with the index. The canvas resolves evidence on its existing map. [ADR 0005](decisions/0005-architectural-diagnostics.md) records the decision.

[Proposal design](proposals.md) adds an in-memory alternative to a specific captured revision or a blank starting point. AIR owns version replay, contract matching, reachability and policy checks. The browser owns selection, layout, confirmation and local file exchange. The server exposes the compiled AIR modules through an import map. [ADR 0006](decisions/0006-proposal-sandbox.md) covers source isolation and history.

[Controlled implementation](transactions.md) keeps proposal intent in AIR. The TypeScript adapter plans exact declarations, emits the test closure and compares independently indexed results. Only the CLI can authorize work, stage files in an OS temporary directory and launch bounded Node tests. Its Node process, path, URL, OS and test reporter imports support that execution boundary. [ADR 0007](decisions/0007-controlled-implementation.md) explains the isolation model.

[Architectural evaluation](evaluation.md) uses the forward trace as the measurement plan. AIR defines targets, validates results and computes gaps. The TypeScript adapter locates test callbacks, resolves assertion imports and adds probes to a separate emission. The CLI runs the approved suite twice. Its reporter uses Node async hooks to isolate observations by case. The canvas connects those observations to the current trace selection. [ADR 0008](decisions/0008-architectural-evaluation.md) explains the evidence boundaries.

[Local runtime intelligence](runtime.md) extends the same approved runner with a bounded event stream (`evaluate --runtime`). AIR validates monotonic timings, async invocation parentage, error identities and state mutation order, computing merged intervals, failure impact and case divergence. The canvas projects observed calls and failures directly onto the map during playback. [ADR 0009](decisions/0009-runtime-intelligence.md) records the evidence limits.

[Agent interoperability](mcp.md) exposes the same deterministic index, tracing, diagnostics and reverse-impact queries over a read-only local stdio MCP server (`apps/cli/src/mcp.ts`) with bounded responses and explicit revision provenance. [ADR 0010](decisions/0010-mcp-server.md) documents the protocol and trust boundaries.

Four private workspaces share contracts. The arrows show **code dependencies**. The optional [canvas server](../apps/cli/src/canvas.ts) sends the completed v2 index and revision-checked source to the browser. [ADR 0003](decisions/0003-read-only-canvas.md) records the trade-offs.

```text
@codemap/canvas ──▶ @codemap/air (contracts and design rules)
@codemap/cli  ──▶  @codemap/typescript-analysis  ──▶  @codemap/air
                          │
                          └──▶  TypeScript compiler
```

| Owner                                                              | Contract and responsibility                                                                                                                                                                                      | Exclusions                                                                                                                 |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| [Canvas](../apps/canvas/src/index.ts)                              | Validate the v2 response, project bounded views, navigate to evidence and manage local layout                                                                                                                    | No filesystem access, new architectural facts or repository writes                                                         |
| [CLI](../apps/cli/src/index.ts)                                    | Parse arguments, [capture inputs](../apps/cli/src/read-selection.ts), host the canvas and [run local transactions](../apps/cli/src/transaction.ts)                                                               | No interpretation of syntax or live checkout edits                                                                         |
| [TypeScript adapter](../packages/typescript-analysis/src/index.ts) | `analyzeTypeScript(repository, files)` consumes a read-only map of relative paths to source texts. It orders inputs, computes their revision and extracts static declarations through an in-memory compiler host | No compiler plugins, package installation, filesystem resolution, user configuration, language server or program execution |
| [AIR](../packages/air/src/index.ts)                                | `createSnapshot(context, sources)` checks module identity, range validity, relationship identity and target membership. `ArchitectureSnapshot` is the authoritative output type                                  | No runtime globals, compiler types, layout, storage or model providers                                                     |

The core receives typed observations from trusted adapters. It cannot prove that a string came from the claimed file. The CLI and [selection validator](../packages/typescript-analysis/src/input.ts) guard the external boundary. The [browser reader](../apps/canvas/src/data.ts) checks the schema version, field shapes and ranges at runtime. The analyzer owns identity and resolution semantics.

TypeScript project references impose a build order. Package exports expose only the library root. The [architecture tests](../tests/architecture.test.ts) compare workspaces and manifests against an ordered allowlist, inspect imports including type references, re-exports and dynamic calls, and test forbidden examples. This checks source dependencies. It cannot establish runtime isolation.

## Selected-file snapshot v1

| Field                           | Meaning                                                                                                                                                                                                                       |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`                 | The integer `1`. A change to identifier scope, range units or relationship meaning requires an explicit compatibility decision                                                                                                |
| `repository`                    | Caller-provided label, scoped by the caller. Match labels only within the same trusted workspace                                                                                                                              |
| `revision`                      | `sha256:` plus the digest of consecutive UTF-8 JSON arrays `[path, text]` in ascending UTF-16 path order. It covers the selected content, including whitespace, BOM and line endings. It has no Git or authenticity guarantee |
| `analyzer`, `evidence`, `scope` | Compiler name and version, `static` evidence and `selected-module-declarations`. Compare results only under compatible analysis policies                                                                                      |
| `modules`                       | Unique path and text length in UTF-16 code units for each selected source, including isolated files                                                                                                                           |
| `relationships`                 | Declaring `source`, decoded `specifier`, `kind`, `typeOnly`, `range`, `id` and `resolution` in source order within each module                                                                                                |

The declaration is the unit of evidence. The arrow goes from the declaring module to the referenced module, including for re-exports. `typeOnly` records a declaration-level `import type` or `export type`. A false value makes no claim about runtime execution or individual named bindings. A side-effect import also counts as a declaration. Dynamic imports, CommonJS calls, import-equals, type queries and implicit framework registrations are outside extraction scope.

A relationship ID is `source#start` within the snapshot. Use repository, revision and ID together for lookup. Re-slice the original text with `text.slice(range.start, range.end)`. The start is inclusive and the end exclusive. Offsets include any leading BOM and preserve CRLF. A shift in text invalidates an old range. Never follow that range into a different revision.

### Resolution and failure

- The adapter matches relative `.ts` and `.tsx` requests exactly. For relative `.js` and `.jsx` paths it applies TypeScript extension substitution in NodeNext ESM mode inside the selection. This is a bounded resolution policy. A full project with different configuration or omitted candidates could resolve differently.
- A resolved declaration names an existing target path. An unresolved one has a reason and no target. `outside-root` denotes upward traversal, `not-in-selection` indicates no matching selected candidate, and `unsupported-specifier` covers package names, aliases, extensionless requests, declaration files and other unsupported forms. There is no synthetic target node.
- Paths are at most 240 characters. Segments use ASCII letters, digits, spaces, dots, underscores, @ and hyphens. Empty segments, trailing spaces or dots, reserved device names and case-folded duplicates fail validation. Use the exact spelling on disk.
- Invalid selection, read error, detected change during a read, invalid UTF-8 or syntax failure stops the CLI with status 1 and no snapshot. Syntax errors report the first compiler code and one-based line and column. Semantic type correctness is outside this command. A successful selection can contain unresolved declarations.
- The read budget limits input bytes and file count. Files are read sequentially. A concurrent replacement or cross-file edit can still mix states. Link checks cannot guarantee isolation in a hostile working tree. Use a frozen checkout for reproducible evidence. Adversarial parser inputs require process isolation and independent CPU, memory and output limits before untrusted ingestion is offered.

## Proposed architecture beyond v1

The following boundaries describe future responsibilities. Add packages only when a working capability needs them.

| Responsibility                | Consumes and produces                                                                                             | Evidence limit                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Revision index                | Authorized, immutable project inputs → file digests, project references, symbol locations and affected dependents | Changing compiler settings or a previously missing dependency can invalidate unchanged source                     |
| Semantic analysis             | Versioned symbols and registrations → calls, decisions, data flow, conditions and port contracts                  | Dynamic dispatch may yield several candidates. Preserve each condition and unresolved segment                     |
| Runtime observation           | Authorized trace spans and build identities → observed events with environment, time and sampling context         | A span establishes one observation. Missing instrumentation leaves a gap                                          |
| Health history and exceptions | Review decisions, prior evidence and fresh findings → drift and overdue reviews                                   | Separate verified violations, hypotheses and optimization opportunities. Missing consumers cannot prove dead code |
| Projections and agents        | Snapshot queries → layout, inspector contents and scoped presentation actions                                     | Model interpretations need labels and citations. A spatial action grants no permission to edit                    |
| Transactions and verification | Approved operations on a base revision → isolated patch, fresh analysis and behavioral results                    | A structurally matching patch can still break behavior. Record both results independently                         |

Treat a multi-party operation as a first-class event or interaction with participant roles. Splitting a queue into direct producer-to-consumer dependencies would invent coupling. Likewise, request, reply, failure and authority may point in different directions. Preserve every constituent ID when aggregating edges. Overlapping groups share a component identity.

Store observations, approved constraints and speculative changes separately. A proposed change names its base revision, objective, operation set, affected contracts, acceptance tests and recovery steps. Invalidate approval when the base or plan changes. Apply only approved operations in an isolated working copy. Reanalyze, compare with intent, run the behavioral baseline and report each operation as verified, failed or still unverified. Partial success stays visible. A database backfill may require forward recovery even after reverting the code.

## Proposed interaction contract

1. **Navigate.** Offer hierarchy from ecosystem through domains, modules, symbols and decisions to source, omitting unsupported levels. Keep the selection under the zoom anchor. Retain pins across lenses and incremental updates. Indicate incomplete indexing and stale results.
2. **Inspect.** Label arrow direction and relationship kind. Separate opposing directions. Give crossings a visual gap and reserve junctions for genuine shared ports. Expand a bundle by kind, condition and direction before showing individual declarations. Unresolved paths terminate at a labeled gap. The inspector shows revision, origin, range, assumptions and contrary evidence.
3. **Trace.** Highlight only supported steps, dim unrelated context and keep landmarks fixed. Synchronize map, logic and source selections by evidence ID. For many-to-many matches offer a chooser. Expose a keyboard-navigable list with the same direction, status and source actions as the canvas. Restore focus on close.
4. **Investigate health.** Select a finding to see the affected functionality, exact evidence, current responsibility, proposed simplification, regression risks and preservation tests. Allow an engineer to record an exception with rationale and review date. Recheck after evidence changes. No universal quality score or automatic deletion.
5. **Design.** Moving, hiding or pinning edits only the view. Explicit design mode creates a separate proposal. Preview additions, removals, port incompatibilities, bypasses and affected paths. Ask for clarification when a gesture could mean more than one change. Offer keyboard commands, undo and cancel before approval. An agent may focus a region without acquiring write access.
