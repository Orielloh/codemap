# ADR 0001 · Start with a local, read-only dependency snapshot

Accepted for the first increment. Applies to [phase 1](../../implementation_guide.md#44-proposed-development-progression) and to the evidence requirements in the [health guide](../../implementation_guide_two.md).

## Decision

An engineer supplies a repository identifier and a finite selection of TypeScript files. A local CLI reads that selection. A compiler adapter extracts declarations from the supplied texts. A runtime-independent Architectural Intermediate Representation (AIR) records the result. These are three packages in one process, released together.

The initial question is **which module declared this dependency, on which target, and where is the evidence?** Answering it exercises identity, direction, evidence, uncertainty and package boundaries before we introduce a renderer or a persistence format for long-term storage.

- Use a directed multigraph. Two declarations between the same modules have separate identities. Cycles in inspected code are representable even though cycles in CodeMap's own package dependencies are prohibited.
- Scope a module key to repository and relative path. Scope a declaration to its source module and start offset within a content revision. This is deterministic for unchanged inputs. A move, rename or split needs separate lineage evidence.
- Resolve against the selected texts only. A partial selection cannot prove the absence of a relationship. Preserve unresolved declarations. Never equate an import with a call, execution, ownership or a finding of redundancy.
- Keep actual observations separate from proposals and engineering policy. A renderer can group or hide relationships without changing the evidence.

## Alternatives and cost

A renderer-first data model would make aggregation and layout state part of architectural identity. A database now would fix query and migration costs before we have workload measurements. A single unpartitioned app would make it easy for compiler or filesystem types to enter the core. Workspace packages cost a small build graph and explicit exports in exchange for enforceable separation.

The TypeScript compiler supplies syntax nodes and diagnostics, at the cost of startup time and a language-specific adapter. Text matching would confuse comments, strings and multiline declarations. A language server would introduce process and project discovery privileges this slice does not need. The compiler API stays behind the adapter. See the [compiler API guide](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API) and [module resolution reference](https://www.typescriptlang.org/docs/handbook/modules/reference.html#file-extension-substitution).

## Acceptance and reconsideration

Require stable JSON under input permutation, exact evidence ranges, preserved parallel and cyclic declarations, no invented targets, explicit failures on malformed input and a test of the compiled CLI. Reject dependency inversions and private imports automatically. Revisit isolation before accepting hostile projects, resolution before reading project configuration, storage when measured queries need it, and identity before comparing refactors across revisions.
