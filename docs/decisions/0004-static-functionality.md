# ADR 0004 · Static functionality and slicing

A project analysis exposes its unchanged v2 index plus an optional, revision-bound semantic query. Reuse the compiler’s canonical declarations and checker. An import graph alone cannot tell whether a function is invoked. Running the checkout would change the trust boundary and observe only particular executions.

Use a separate versioned trace contract. A callable is identified by its indexed symbol. Each operation has a revision-local ID, owner, exact range, lexical control context and direct inputs. Calls name a definition only when a supported reference resolves to one implementation. Preserve unresolved sites. Do not expand a nested callback as if registration executed it. Expose writes and exits without asserting persistence, authorization intent or actual execution order.

Start with bounded forward and reverse call neighborhoods and a backward dependency slice for a selected operation. Both directions means the union of two searches from the entry. Keep cycles, bound work and report truncation. A slice approximates dependencies under the supported syntax. It cannot prove a value or rule out other behavior. Keep flow extraction in the TypeScript adapter, traversal in AIR and selection in the browser.

Accept when an independently specified branching fixture preserves aliases, conditions, returned data, errors and unknown calls, excludes unrelated operations from a slice, terminates on cycles and rejects stale queries. A canvas selection, logic step and source selection must resolve to the same evidence, with a chooser for overlapping sites. Refresh invalidates the investigation. Runtime paths, cross-process messages, durable saved maps and AI interpretations require separate contracts.
