# Architectural diagnostics

Run `pnpm canvas` and open **Health**. Choose **Boundary** and a directory crossing. Follow a declaration to its source and use **Back to finding** to compare the next one. Under **Contribution**, select **Selected file capture** and open **Trace** to see the calls, conditions and input slices behind that workflow. Select a file on the map to see its dependency profile and related workflows. Select an indexed function in a file node to see the workflows that reach that symbol.

The lens keeps the map layout and highlights the selected evidence. Only indexed declarations produce dependency wires. Open a trace for call paths. **Filters** combines category, severity, confidence, evidence type, map region and workflow. The counts reflect the filters. On narrow screens switch between **View map** and **Findings**. Refreshing to a different revision clears the investigation.

## What the evidence supports

| Category     | Measurement                                                                                                                                                                 | Interpretation                                                                                                                                                                                                                                                                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cohesion     | Weakly connected sets within each immediate directory, using direct imports and re-exports in either direction                                                              | Several sets merit a look at shared responsibilities. Independent tests and adapters often belong together. A shared utility alone can connect otherwise unrelated code.                                                                                                                                                                                         |
| Coupling     | Distinct incoming and outgoing modules, outgoing peers in other directories, unresolved declaration count and strongly connected groups                                     | Parallel declarations remain inspectable. Self-imports form cycles but add no peers. A type-only cycle can vanish at runtime. Profiles are ordered by outgoing peer count within their priority.                                                                                                                                                                 |
| Boundary     | Direct outgoing declarations across directories and results for each explicit prohibited direction                                                                          | Includes types and re-exports. Missing endpoints are outside scope. A zero count covers resolved declarations only. Transitive, dynamic and external dependencies need separate checks.                                                                                                                                                                          |
| Redundancy   | Groups of supported callable bodies with matching TypeScript parse structure and token fingerprints, plus synchronous pass-through wrappers forwarding parameters unchanged | Ignores formatting and comments and normalizes simple parameters and local variable bindings. Retains operators, literals and shorthand keys. Bodies shorter than 12 tokens are skipped to reduce trivial matches. Pass-through wrappers may still serve intentional API stability or decoupling roles. Equivalent algorithms written differently can be missed. |
| Contribution | Distinct implementations visited by each named [forward trace](functionality.md), inverted by symbol and module                                                             | Importing a file alone does not demonstrate workflow participation. Gaps count unresolved and unsupported operations. Truncation records a traversal limit. Check both before drawing conclusions about absence.                                                                                                                                                 |

A module with no indexed consumer can have an external entry point. An imported module outside the named traces may support a different workflow. Explicit roles explain ownership independently of observed links. The report grants no authority to change or remove an implementation.

## Declare the scope

The optional [root policy](../codemap.json) is input to analysis. Without it, the structural checks and missing-consumer inventory still run. Add only the lists you need.

```json
{
  "version": 1,
  "boundaries": [
    {
      "from": "core",
      "to": "ui",
      "level": "required",
      "reason": "Keep core independent of rendering."
    }
  ],
  "workflows": [{ "name": "Submit", "file": "core/start.ts", "symbol": "submit" }],
  "roles": [
    {
      "file": "ops/recovery.ts",
      "kind": "isolated",
      "reason": "Invoked during recovery exercises."
    }
  ]
}
```

Use exact repository-relative paths with forward slashes. Each boundary endpoint matches a file or directory prefix at a segment boundary. Levels are `required` and `advisory`. Workflows use indexed symbol names, including `Class#method` for instance methods. Role kinds are `isolated`, `infrastructure` and `external`. Missing files or entries remain visible. Keep policy text free of secrets.

The parser accepts JSON up to 65,536 UTF-16 units, with at most 32 entries per list and nonempty trimmed strings of up to 300 units. Unknown fields, repeated workflow names, role files or boundary pairs, traversal and invalid values fail diagnostics. Index and trace queries remain available for a malformed policy within the capture limits.

## Reproduce a finding

After `pnpm build` run `pnpm --silent diagnostics codemap`. Append an optional project configuration. In another trusted checkout use `node /absolute/path/to/CodeMap/apps/cli/dist/index.js --diagnostics my-project`. Exit 0 means no required match, 2 means a required rule matched and 1 means the command failed. Both 0 and 2 emit JSON. Review unchecked rules before relying on these results in CI. Protect changes to the policy independently.

The CLI pairs `index` v2 with `report` v1. Match repository, analyzer and revision before joining. Look up each finding's `rule` in `report.rules` for its caveat, review action and preservation check. Resolve `modules`, `links` and `symbols` against module IDs, dependency IDs and symbol IDs respectively. Source offsets follow the [index contract](project-index.md). `profiles` gives the module-to-workflow mapping. `workflows` supplies the reverse mapping to implementation IDs. A null entry means no trace ran.

The browser requests the report on demand and the local server retains it for the current snapshot. The browser pages results after loading the report. Input limits and bounded traces still apply. The synchronous scan can occupy the server until it finishes. Canceling a browser request discards the response. No runtime observations or historical comparisons are collected.

[ADR 0005](decisions/0005-architectural-diagnostics.md) explains the trade-offs. [Diagnostic fixtures](../tests/diagnostics.test.ts) exercise misleading look-alikes. Use `pnpm benchmark` to check graph depth, then evaluate representative workloads before changing limits.
