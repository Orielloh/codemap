# MCP server for coding agents

CodeMap provides a local, strictly read-only Model Context Protocol (MCP) server over stdio so coding agents can query verified architecture, trace execution paths, inspect diagnostics and measure reverse impact before editing code.

## Run it

Build CodeMap once with `pnpm build`, then launch the server from any trusted TypeScript checkout:

```sh
pnpm --silent mcp codemap
```

For another local checkout, run the compiled entry point by absolute path from that checkout root:

```sh
node /absolute/path/to/CodeMap/apps/cli/dist/mcp.js my-project [tsconfig.json]
```

## Available tools

All tools are read-only, bounded and return exact `repository`, `revision` and `evidence: "static"` provenance:

| Tool                     | Purpose                                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------- |
| `codemap_overview`       | Package groups, discovered platform features, folder cohesion, misplaced modules, and links         |
| `codemap_search`         | Case-insensitive search across indexed modules and symbols, returning canonical IDs                 |
| `codemap_inspect_module` | Full details for one module: role, intent, folder placement review, symbols, exports and links      |
| `codemap_trace`          | Forward, reverse or bidirectional static call trace with optional backward input slicing            |
| `codemap_feature_map`    | Left-to-right cumulative Feature Evolution (foundations → final feature across folders) & call flow |
| `codemap_diff`           | Compare current architecture against git history: changed files, new crossings & impacted features  |
| `codemap_diagnostics`    | Boundary violations, cycles, cohesion, clones and workflow gaps (defaults to actionable severities) |
| `codemap_impact`         | Direct importers, transitive reverse dependents, reverse callers and affected declared workflows    |

## Trust boundaries

The server reads only indexed project files inside the working directory, caches the index by file-stat stamp and never writes files, executes repository code or runs tests. Every query is bounded and marks truncated output explicitly. See [ADR 0010](decisions/0010-mcp-server.md) and [tests/mcp.test.ts](../tests/mcp.test.ts).
