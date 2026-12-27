# CodeMap

CodeMap maps the static architecture of a local TypeScript project. Follow a dependency from a project group to the import, binding or definition that supports it. The [living canvas](docs/canvas.md) and the JSON CLI share a single project index. The index and browser keep the checkout read-only. Approved dependency edits run in a separate local copy.

## Run it

Use Node.js 24.15 or later in the 24.x line and pnpm 10.33.2. The reference versions are in [.node-version](.node-version) and [package.json](package.json). From the repository root run the following commands.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
pnpm canvas
```

Open the loopback address printed by the server, normally [127.0.0.1:4173](http://127.0.0.1:4173/). Use a trusted checkout and local machine. Indexed source is available to local processes while the server runs. Press Ctrl+C to stop it. To print the same project index as JSON, run `pnpm --silent index codemap`.

Choose **Trace** and search for `readSelection`. Select its call to `validateSelection` on the map to see the exact source statement. Use **Slice inputs** to isolate relevant data and guards, or switch to **Reverse** to find callers. The [tracing guide](docs/functionality.md) covers supported syntax, unresolved dispatch and analysis limits.

Open **Health** for [architectural diagnostics](docs/diagnostics.md). Review cohesion, coupling, matching function bodies, boundary rules and workflow contributions on the same map. Run `pnpm --silent diagnostics codemap` to print the report with its index. See [codemap.json](codemap.json) for the repository's declared rules, roles and entries.

Choose **Design** to open the [proposal sandbox](docs/proposals.md). Start with indexed modules or a blank architecture, declare ports, check proposed connections and compare versions. **Export JSON** preserves every branch before you reload the tab.

Choose **Trace → Coverage** for [architectural evaluation](docs/evaluation.md). Compare individual tests against the selected functionality, inspect observed branches and export verification gaps. Try the indexed `testLeads` function with its own suite.

Choose **Trace → Runtime** for [local runtime intelligence](docs/runtime.md). Record bounded execution events (`pnpm --silent evaluate --runtime ...`) and replay observed calls, timing, state writes, failures and case diffs directly on the map.

Run `pnpm --silent mcp codemap` to expose CodeMap’s read-only [MCP server](docs/mcp.md) to external coding agents over stdio (`codemap_overview`, `codemap_search`, `codemap_inspect_module`, `codemap_trace`, `codemap_diagnostics`, `codemap_impact`).

Use **Design → History → Review implementation** to inspect a proposal. The [controlled implementation guide](docs/transactions.md) walks through CLI approval, isolated TypeScript dependency edits, verification with a trusted Node test suite and guarded rollback.

The [project index](docs/project-index.md) follows `tsconfig.json` and its project references. Find `TypeScriptProject` in the CLI module's bindings. Its dependency points to a package entry point and the binding points to the class definition behind that entry point. To focus on a single project, use `pnpm --silent index codemap apps/cli/tsconfig.json`.

Run project mode only in a trusted, stable checkout. It captures TypeScript and configuration candidates under the working directory before filtering by project. The limit is 10,000 inputs and 64 MiB. Output can contain sensitive paths, names and specifiers.

### Inspect a selection without a project

```sh
pnpm --silent analyze codemap apps/cli/src/index.ts apps/cli/src/read-selection.ts
```

The example analyzes CodeMap itself. Find `./read-selection.js` in the JSON. It points from `apps/cli/src/index.ts` to `apps/cli/src/read-selection.ts`. The `node:fs` import remains unresolved because it names a built-in module outside the supported file resolution policy. Reverse the input order to get the same snapshot.

After `pnpm build` you can also invoke `node apps/cli/dist/index.js --help`. To inspect another local checkout, run the built entry point by absolute path from that checkout. Use an identifier such as `my-project` followed by relative file paths. The identifier is a label you supply. It does not request network access.

**Use a trusted, stable working directory.** Select 1–256 UTF-8 `.ts` or `.tsx` files totaling at most 4 MiB. Use forward slashes, exact case and portable names. Declaration files, traversal, links and duplicate paths are rejected. The command does not install, execute or follow dependencies of the inspected sources. Output includes file names and import specifiers, which can be sensitive. Keep it local unless authorized to share it.

## Work in the repository

| Command          | What it checks or changes                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------- |
| `pnpm check`     | Lint, formatting, strict compilation, build, contract, integration and boundary tests     |
| `pnpm build`     | Emit the application and its dependencies to package-local `dist` directories             |
| `pnpm clean`     | Remove TypeScript project outputs before a clean build                                    |
| `pnpm test`      | Build, then run the Node test suite. The link test uses the installed pnpm workspace link |
| `pnpm format`    | Apply Biome formatting. The original engineering guides are excluded                      |
| `pnpm benchmark` | Check a 200-module selection and a 2,000-module project cycle before and after an edit    |
| `pnpm audit`     | Check the lockfile against registry advisories. Requires network access                   |

The [verification workflow](.github/workflows/verify.yml) targets Windows and Linux. Keep builds reproducible with the pinned toolchain and frozen lockfile. Review lifecycle script requirements before enabling any.

## Read before changing the design

1. [Engineering constitution](AGENTS.md), [foundational guide](implementation_guide.md) and [architectural health guide](implementation_guide_two.md) define the engineering and product intent.
2. [Architecture and snapshot contract](docs/architecture.md) describes the current implementation, its limitations and the proposed interactions. [ADR 0001](docs/decisions/0001-local-analysis.md) records the first trade-offs.
3. [Edge cases](docs/edge-cases.md) and [roadmap and evaluation](docs/roadmap.md) track unresolved risks, product decisions and acceptance criteria.

Before adding a capability, define the observable behavior and a failure case. Add a fixture, implement the smallest coherent change, run the checks and review the diff. Changes to package dependencies require an explicit review of [the boundary policy](tests/architecture.test.ts). Describe any change to evidence semantics, compatibility or trust boundaries in the same review.
