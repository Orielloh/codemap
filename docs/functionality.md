# Static functionality tracing

Open `pnpm canvas`, choose **Trace**, search for `readSelection` and press Enter. This workflow is implemented in CodeMap’s own CLI.

1. Follow the arrow from **cli** to **typescript-analysis**. The selected operation calls `validateSelection`. **Go to definition** opens its implementation behind the package export. Arrow counts represent call sites while tracing. The normal map counts import and re-export declarations.
2. Select the loop decision `paths` in the logic pane. The marked rows belong to the iteration. Choose a branch in the source pane to inspect its operations. A condition can be nested under earlier decisions.
3. Select `readSource(path, remaining)` in the source pane. The same characters belong to a call and a binding. Choose the call and select **Slice inputs**. The logic pane and map narrow to the supported dependencies. **Show full trace** restores the neighborhood. The source pane keeps surrounding code for orientation.
4. Choose **Trace from here** on a resolved call to start from its target. Other operations start from their containing function. **Reverse** shows callers, their call sites, guards and inputs. **Both directions** combines this with the forward search. Escape closes the investigation. On narrow screens use the Logic, Map and Source tabs.

Use **Coverage** on a full forward trace to [compare test observations with its operations](evaluation.md). Reverse neighborhoods and input slices omit operations and cannot serve as the measurement denominator.

A missing caller is inconclusive. Calls from module initialization, nested functions, callbacks and other unsupported contexts can enter the system without an indexed caller.

## What the evidence establishes

This is a bounded static analysis of TypeScript syntax and compiler symbols. Operations are grouped by implementation in breadth-first discovery order. Inputs are listed before their consumers. The sequence does not establish runtime order, path feasibility, actual dispatch, authorization policy or a complete set of effects.

- Entry points include indexed functions with bodies, named class methods, constant arrow and function bindings, and supported default implementations. Direct identifiers, namespace calls and class-qualified static calls can resolve through the checker to a single indexed body. Ambiguous definitions are excluded.
- Instance dispatch, unknown names, constructors, computed or optional calls, and many external operations are unresolved. A nested function or class is marked as a boundary. Registering a callback does not establish when it runs.
- Decisions include if/else, simple early exits, conditional expressions, short-circuit conditions, parameter defaults, catch blocks and common loop guards. Writes, awaits, throws and explicit returns have their own evidence. Switch fallthrough, complex loop control, implicit exceptions, reassignments through aliases, async scheduling and the effects of external methods are outside the model. Unsupported syntax can omit dependencies. Counts of gaps describe explicit sites only.
- A slice follows operands, guards, local declarations, preceding possible local writes, indexed callee returns and caller arguments for parameters. It can include multiple possible definitions and arguments. It does not model heap identity, loop-carried values, parameter-by-parameter propagation or path-sensitive state. Treat it as a review aid.
- The traversal budget is 320 operations before filtering caller context. The first reverse query builds a per-revision caller index using the same bounded extraction for each function. A partial result is flagged if the neighborhood or reverse scan hit a limit. Large projects still incur a synchronous first reverse scan. Canceling a browser request does not interrupt that server pass.

## Query contract

`TypeScriptProject.analyze(files, signal?)` returns the established v2 `index`, supported `functions` as canonical symbol IDs, and `trace({ entry, direction, criterion? }, signal?)`. Direction is `forward`, `reverse` or `both`. Use a step ID from the same query and revision as the optional slicing criterion. The [trace contract](../packages/air/src/trace.ts) carries repository, revision, analyzer, static origin, direction, step list, truncation and optional slice membership. Each step resolves through its indexed symbol to a module and a half-open UTF-16 range. A step ID is local to a revision. Labels are short source excerpts and can contain sensitive text.

The [local server](../apps/cli/src/canvas.ts) accepts same-origin GET requests to `/functions` and `/trace` with the current revision and the same request protections as `/source`. Missing or superseded revisions return 409. Invalid direction or missing entry returns 400. Unsupported entries and invalid criteria return 422. The browser checks revision, symbol membership, operation links and ranges, discards superseded requests and closes the trace when the project revision changes.

See [ADR 0004](decisions/0004-static-functionality.md), [branching fixtures](../tests/trace.test.ts), [projection and contract tests](../apps/canvas/test/graph.test.ts) and the [2,000-module regression benchmark](../benchmarks/project.ts).
