# Controlled implementation

Use **Design → History → Review implementation** with an indexed draft. Inspect each original declaration, select a behavioral suite and export the proposal to the checkout root. This workflow can redirect an existing import or re-export to another indexed implementation, or disconnect an exact declaration. It does not invent functions, adapters, components or new bindings. Those cases stop the entire plan. Proposed port labels describe intent. The executable change is limited to the module declaration.

## Review and authorize

Build CodeMap using `pnpm build`. Use Node 24.15 or later in the 24.x line. In the checkout being analyzed, run the compiled CLI. Replace the path to CodeMap and the sample names with the actual values. The repository label and optional final TypeScript configuration must match the canvas.

```sh
node /path/to/CodeMap/apps/cli/dist/transaction.js review shop codemap-proposal-v3.json checkout.test.ts
```

In CodeMap's own workspace, `pnpm --silent transaction` also invokes this entry point. Review is local and does not execute the project. Examine `before` and `after` for each source edit, affected workflow names, declared ports, warnings and the acceptance check. Verify that the test and its dependencies are trusted and actually exercise the requirement. If any item is unacceptable, stop here or change the draft and repeat review.

The review digest covers the checkout path, captured revision, analyzer, configuration, proposal file digest, selected head, concrete edits, suite and execution policy. Treat the proposal and repository as untrusted input. Only an explicit local CLI invocation authorizes execution. The digest is a content identifier. It does not authenticate an individual or provide multi-user approval. Never automatically pipe a review into apply.

```sh
node /path/to/CodeMap/apps/cli/dist/transaction.js apply shop codemap-proposal-v3.json checkout.test.ts --approve REVIEWED_DIGEST
```

Use the exact digest printed by the reviewed invocation. A changed source, configuration, proposal, suite or policy requires another review. Running apply again with unchanged inputs authorizes another independent copy.

## Read the result

The runner first executes the selected suite on a clean emission from the original capture. A failing, empty, skipped or unrelated baseline cannot advance. After a freshness check, CodeMap creates a private temporary directory. It stages captured project inputs under `source` and saves original bytes for affected files under `original`. The live checkout is never written. This also works with uncommitted files or an unborn Git branch.

CodeMap replaces declarations in the isolated source, rereads the result, checks every file against the approved plan and constructs a new TypeScript index. It compares ordered dependency occurrences, targets and bindings, checks required boundaries and compares compiler diagnostic counts by file, code and message. These diagnostics come from the bounded, library-free [index environment](project-index.md). Run the normal project compiler and broader checks independently before adoption.

After structural success the same test runs on a fresh candidate emission. Both runs must pass the same nonempty test sequence. An unchanged test name does not prove equal coverage. The result includes separate `baseline`, `structural` and `candidate` evidence when those stages ran. Per-declaration conformance is scoped to the containing module. A failed module check prevents crediting any of its edits. Workflow membership describes the original scope, not measured impact.

| Exit | Outcome                                                                                 |
| ---- | --------------------------------------------------------------------------------------- |
| 0    | Review, successful isolated verification or verified manual rollback                    |
| 1    | Invalid request, stale or mismatched approval, unsupported input or preparation failure |
| 2    | Baseline rejected, or implementation failed and the isolated source was restored        |
| 3    | Rollback refused or recovery needs attention. Preserve the workspace for investigation  |

A successful run returns `verified-in-isolation`, an isolated `source` directory, workspace `id` and recovery `receipt`. The parent directory holds `approval.json`, `recovery.json` and `verification.json`. In the sandbox use **Inspect verification JSON** to compare the latter with the exact exported draft and revision. The browser treats this as unauthenticated historical evidence. It never approves changes or updates the index from a report. A later rollback supersedes the candidate's on-disk state.

## Recover

On a failure after staging, CodeMap attempts rollback automatically. To withdraw a successful candidate use the same checkout and system temporary directory.

```sh
node /path/to/CodeMap/apps/cli/dist/transaction.js rollback WORKSPACE_ID RECEIPT
```

The receipt binds the recovery record and workspace. CodeMap checks the current and backup bytes for every affected file before replacing any file. It accepts an already restored file, so recovery can resume after a partial write. The reconstructed input must match the original revision. After restoration a fresh index must match again. A separate timestamped rollback record preserves the outcome. If a hash, path or revision disagrees, retain the directory, inspect differences and preserve any intervening edits. Never force an overwrite. A process interruption can require manual recovery using the workspace ID and receipt in `approval.json`.

Keep workspaces and JSON private. They can contain full source, paths and implementation details. The operating system can clear temporary directories. Retain any needed evidence in a trusted location and remove copies when no longer required. There is no automatic merge, deployment, external compensation or rollback of side effects.

## Execution limits

Use a trusted, stable local checkout and temporary directory outside it. The selected suite must be indexed as `*.test.ts` or `*.spec.ts`. The runner emits a bounded TypeScript ESM dependency closure using relative `.ts` and `.js` specifiers and Node built-ins. The emitted JavaScript must statically import all changed modules, directly or transitively. Unused and type-only imports erased during compilation provide no evidence of execution. Package dependencies, project build plugins, aliases, nonstandard loaders and external services are outside this runner. Test and declaration files are excluded as edit sources. Use portable, nonhidden relative paths.

The suite is limited to 256 reachable modules and 4 MiB of TypeScript source. Each execution has a 15-second timeout, a 256 MiB V8 old-space limit and bounded process output. It uses a fresh directory, a fixed Node executable, no shell, a cleared environment and Node permissions granting read access to the emitted tree and reporter. **Run trusted code only.** Node’s process restrictions cannot contain hostile code. Network effects, resource abuse and changes to external systems are outside the recovery guarantee. Never approve untrusted code or tests with external effects. An isolated pass establishes only the checks listed above. Verify access controls, integration behavior and the human acceptance check separately.

See [ADR 0007](decisions/0007-controlled-implementation.md) and [the regression fixtures](../tests/transaction.test.ts).
