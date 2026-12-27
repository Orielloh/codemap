# ADR 0002 · A source index scoped to a TypeScript project

Accepted for [increment 2](../roadmap.md). Keep the selection API and its v1 output stable. Introduce a separate project snapshot because project resolution, symbol identities and the revision inputs have different semantics.

Use an in-memory compiler host over a bounded capture of project sources and metadata. A virtual root keeps absolute machine paths out of identities. A single program shares the checker across reference boundaries. Select resolution settings by the importing file's configuration and map workspace package exports to their selected source through declared compiler outputs. This avoids executing builds, traversing dependency links or trusting stale declaration artifacts. It trades exact emulation of separate build environments for a single, inspectable source view.

Key modules by repository and path, and symbols by module and declaration name. Use compiler alias resolution for the link to an original declaration. Offsets identify evidence within a revision. They are too volatile to identify components. Content hashes would merge identical implementations and break identity on body edits. Moving or renaming a component creates a new key pending independently supported lineage.

Cache syntax in the owning indexer and refresh semantic links against the complete current project. An unchanged importer can change meaning when a previously missing module appears. Persistent caching or selectively reusing semantic results requires reliable invalidation of failed lookups, ambient declarations and resolution settings. Revisit after measuring the refresh workload.

Acceptance requires directional import evidence and named targets across a workspace boundary, explicit gaps, no source execution, stable IDs on edits and identical results to fresh indexing after additions, edits, deletions and renames.
