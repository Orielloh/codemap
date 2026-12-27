# ADR 0010 · Read-only local MCP server

Expose CodeMap’s deterministic project index, tracing, diagnostics and reverse-impact queries to external coding agents over a local stdio Model Context Protocol (MCP) server (`apps/cli/src/mcp.ts`). Implement the minimal newline-delimited JSON-RPC 2.0 subset (`initialize`, `ping`, `tools/list`, `tools/call`) directly without adding external runtime dependencies or weakening the workspace dependency boundary policy.

Keep every MCP tool strictly read-only (`readOnlyHint: true`, `destructiveHint: false`). No MCP call may write repository files, execute tests, install packages or read arbitrary paths outside the indexed TypeScript project. Revalidate the workspace file-stat stamp on each tool call so edits invalidate cached analyses automatically, and include the exact `repository`, `revision`, `analyzer` and `evidence: "static"` fields on every response.

Bound every response (`limit`, `maxSteps`, `maxDepth`, 256 KiB inbound message cap) and report truncation explicitly so agents inspect targeted regions rather than ingesting an entire repository graph. Default `codemap_diagnostics` to actionable findings (`Required` and `Review`) while allowing explicit opt-in to informational profiles.

Verify lifecycle handshakes, tool schemas, revision freshness, reverse impact, malformed JSON and missing-target error handling over a live stdio child process. Write-capable agent transactions, multi-tenant authentication and remote transports remain outside this scope.
