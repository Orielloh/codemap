# Architectural evaluation coverage

In **Trace**, select a function and open **Coverage** on its full forward trace. Choose **Run locally** to see indexed suites grouped by references to the entry, references to another trace participant and other candidates. A symbol reference can be type-only, dormant or unrelated. Indexing and opening the canvas never run a test.

## Measure one functionality

Use a trusted, stable checkout with Node 24.15 or later in the 24.x line. Build CodeMap with `pnpm build`. For a reproducible example in CodeMap itself, trace `testLeads` and review the evaluation below. For a different project, run the absolute path to CodeMap's compiled `apps/cli/dist/evaluate.js` with Node from that project. The repository label, canonical symbol ID, indexed suite path and optional final configuration path must match the canvas.

```sh
pnpm --silent evaluate codemap "module:codemap/apps/canvas/src/test-leads.ts#testLeads" apps/canvas/test/coverage.test.ts
```

Review the case ranges, targets, checkout, source revision, emission fingerprint and execution policy. Read the suite and its dependencies. Only approve trusted tests without external effects. Use the exact reviewed digest in place of REVIEWED_DIGEST. A changed plan requires another review. The digest identifies local content and carries no identity or shared authority.

```sh
pnpm --silent evaluate codemap "module:codemap/apps/canvas/src/test-leads.ts#testLeads" apps/canvas/test/coverage.test.ts --approve REVIEWED_DIGEST > evaluation.json
```

Choose **Load report**. Use the test selector and the **Gaps**, **Observed** and **Unknown** filters. Select a row to follow its operation to the map and source pane. **Export gaps** writes proposed checks for this selection, including unsupported sites. A proposed check still needs an engineer to specify correct outcomes. Loading evidence never changes source, the index or a transaction decision.

## What counts

| Evidence               | Interpretation                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Unmeasured             | No matching report is loaded.                                                                                                  |
| Observed               | At least one passing case entered the selected function and recorded this outcome.                                             |
| Unobserved             | No such case in this selection recorded the outcome. Other suites may cover it.                                                |
| Unknown                | An unresolved call, nested boundary, parameter default, catch or iteration decision lacks a supported measurement.             |
| No supported assertion | The case entered the function but recorded no completed synchronous Node assertion at a supported site. Inspect custom checks. |

The denominator includes function entries, resolved call sites returning normally, explicit and concise returns, completed writes, explicit throws and both outcomes of supported predicates. Boolean and short-circuit conditions use truthiness. Nullish checks distinguish missing values from zero or false. A promise returning from a call reveals nothing about eventual fulfillment. Write evidence records the site, never state values. Unknowns and the 320-operation [trace limit](functionality.md) stay visible separately. Unmodeled syntax, implicit failures and external dispatch can leave additional gaps.

A case is the attribution boundary. Initialization and unrelated cases receive no credit. A test may invoke a shared collaborator separately within the same case. Co-occurrence cannot establish call ancestry, complete paths, contract validity or the adequacy of an assertion. The checker resolves direct Node assertion imports, including aliases, before recording normal completion. The [supported methods](../packages/typescript-analysis/src/assertions.ts) exclude promise assertions. Helper checks outside the test declaration and custom assertion libraries need manual review.

## Execution and evidence contract

Review prepares a temporary emission in memory. Approval runs the original suite and a separately instrumented emission through the [bounded transaction runner](transactions.md#execution-limits). Each run needs a nonempty, matching sequence of passing test names and nesting levels. Skips, failures, timeouts, a different test set or a stale capture prevent publication. Exit 0 means review or a successful measurement, 1 means invalid inputs, approval or preparation failure, and 2 means a rejected run. Missing coverage alone does not fail a run.

Use 1–64 direct, top-level `test("name", callback)` declarations imported from `node:test`. Callbacks can be synchronous or async with at most one context parameter. Each case has a separate asynchronous scope. Await work whose effects should count. The suite must be an indexed `.test.ts` or `.spec.ts` file using supported relative ESM imports and Node built-ins. The restricted child processes cannot contain hostile code. Network effects remain possible. There is no live checkout instrumentation, package installation or automatic execution of repository scripts.

[AIR evaluation v1](../packages/air/src/evaluation.ts) binds the repository, revision, analyzer, configuration, entry, suite, timestamp and Node version. The two identity hashes correspond to the baseline and instrumented test sequences. Each test has a one-based line, half-open UTF-16 source range, zero-based target slots and assertion offsets. Cases are ordered by source. The report omits test names, values and source text. Treat paths and symbol IDs as private. The canvas accepts one report up to 1 MiB at a time and recomputes coverage against the current trace. Imported evidence is unauthenticated and can be forged. The report lasts only for the active trace.

See [ADR 0008](decisions/0008-architectural-evaluation.md) and [regression scenarios](../tests/evaluation.test.ts).
