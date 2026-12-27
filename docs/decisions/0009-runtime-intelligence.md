# ADR 0009 · Local runtime evidence

Extend the existing approval and isolated Node runner with a distinct runtime mode. Keep the original coverage contract and acceptance rules intact. Coverage sets discard order, repetition, timing and failure identity. Replay needs a separate bounded event stream. Importing distributed traces would require clock reconciliation, identity mapping and redaction contracts that the local runner can avoid.

Use the full forward trace as a versioned operation dictionary. Record monotonic times and asynchronous invocation parents, with per-case error object identities, binding locations and no payloads. Keep explicit throw, invocation failure and catch distinct. Compare ordinary and measured test identities and outcomes. Retain reproducible failing cases as diagnostic evidence with a nonzero exit code. Never accept a failed runtime report as passing coverage.

Compute interval overlap and distinguish process CPU from wall time. Monetary estimates require an explicit rate. Keep state mutation history separate from inferred data dependencies. The browser validates imported records against the current trace before playback. Imports remain unauthenticated.

Verify concurrent children, recursive and repeated calls, swallowed and propagated errors, stable failures, state ownership, truncation, causally impossible records, stale revisions and secret redaction. Test synchronized source navigation and mobile controls. Instrumentation can perturb timings and scheduling. This design supports local investigations, not production monitoring.
