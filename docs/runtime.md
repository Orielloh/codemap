# Local runtime intelligence

In **Trace**, select a function and open **Runtime** on its full forward trace. Choose **Run locally** to generate the approval command for an indexed `node:test` suite, or choose **Load runtime JSON** to replay a saved report on the map and source pane.

## Record a local run

Use a trusted, stable checkout with Node 24.15 or later in the 24.x line. Build CodeMap once with `pnpm build`. Review the execution plan before running any test code:

```sh
pnpm --silent evaluate --runtime codemap "module:codemap/apps/canvas/src/test-leads.ts#testLeads" apps/canvas/test/coverage.test.ts
```

Inspect the cases, operation list, source revision, emission fingerprint and execution limits. Only approve trusted suites without external side effects. Repeat with the exact reviewed digest and save the output:

```sh
pnpm --silent evaluate --runtime codemap "module:codemap/apps/canvas/src/test-leads.ts#testLeads" apps/canvas/test/coverage.test.ts --approve REVIEWED_DIGEST > runtime.json
```

If any test fails reproducibly across both runs, the command still publishes the recorded failure trace as diagnostic evidence and exits with status `2`. A failed runtime report is never accepted as passing coverage.

## Replay on the canvas

Choose **Load runtime JSON** in **Trace → Runtime**. The browser validates every event, frame parent, timestamp and error ID against the active forward trace before playback:

- **Map projection** highlights only the modules and call edges observed in the selected test case, counts observed parent-to-child calls, dims unexecuted static branches and marks failed invocations in red.
- **Events** steps through calls, branch predicates, awaits, state writes, throws and catches synchronized with the source pane.
- **Timing** shows per-invocation spans, inclusive wall time, await waits and concurrent sibling counts, counting overlapping intervals once.
- **State** tracks binding and write locations in execution order without recording private values.
- **Failures** links identical thrown Error objects across `throw`, `fail` and `catch` events and identifies potentially affected callers within the trace.
- **Cost** reports process CPU time alongside an explicit user-supplied USD/CPU-hour calculator. No LLM or provider billing is captured.
- **Compare cases** diffs two recorded test cases, reporting wall/CPU deltas and jumping directly to the first divergent event.

## Execution limits

Runtime recording uses the same [bounded local runner](evaluation.md#execution-and-evidence-contract): 1–64 top-level `node:test` cases, relative ESM imports and Node built-ins, 256 reachable modules, 4 MiB source budget and up to 2,048 recorded events per report (`executionLimit`). Instrumentation perturbs timing and scheduling; treat results as local diagnostic evidence rather than production telemetry. Imported reports are unauthenticated and valid only for the matching revision and trace.

See [ADR 0009](decisions/0009-runtime-intelligence.md) and [regression scenarios](../tests/runtime.test.ts).
