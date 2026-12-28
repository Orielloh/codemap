export interface McpContextSelection {
  readonly label: string;
  readonly path?: string;
  readonly detail: string;
  readonly prompt: string;
}

export interface CodeMapMcpBridge {
  readonly request: (
    path: string,
    params?: Record<string, string>,
    method?: "GET" | "POST",
    body?: unknown,
  ) => Promise<Response>;
  readonly subscribeDirectives: (listener: (directive: unknown) => void) => void;
  readonly attachContext: (item: McpContextSelection) => void;
  readonly askAgent: (prompt: string) => void;
  readonly openSource: (relPath: string) => void;
  readonly canAskAgent: () => boolean;
}

declare global {
  // eslint-disable-next-line no-var
  var __CODEMAP_MCP_BRIDGE__: CodeMapMcpBridge | undefined;
}

export function getMcpBridge(): CodeMapMcpBridge | undefined {
  return globalThis.__CODEMAP_MCP_BRIDGE__;
}

export function isMcpApp(): boolean {
  return globalThis.__CODEMAP_MCP_BRIDGE__ !== undefined;
}
