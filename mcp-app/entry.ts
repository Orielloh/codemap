import { App } from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "CodeMap", version: "0.1.5" }, {}, { autoResize: false });

let rootDir = "";
let directiveSeq = 1;
const directiveListeners = new Set<(directive: unknown) => void>();
const pendingDirectives: unknown[] = [];

function emitDirective(directive: unknown) {
  if (directiveListeners.size === 0) {
    pendingDirectives.push(directive);
    return;
  }
  for (const fn of directiveListeners) fn(directive);
}

function toFileUri(baseDir: string, relPath: string): string {
  const normRoot = baseDir.replaceAll("\\", "/").replace(/\/+$/, "");
  const cleanRel = relPath.replaceAll("\\", "/").replace(/^\/+/, "");
  const joined = normRoot ? `${normRoot}/${cleanRel}` : cleanRel;
  if (/^[A-Za-z]:\//.test(joined)) return `file:///${encodeURI(joined)}`;
  return `file://${encodeURI(joined)}`;
}

async function callRpc(
  path: string,
  params: Record<string, string> = {},
  method: "GET" | "POST" = "GET",
  body?: unknown,
): Promise<Response> {
  // Handle chunked /index loading transparently so massive 2,500+ file monorepos never exceed payload caps.
  if (path === "index" && method === "GET") {
    const first = await callRpcRaw("index", { ...params, page: "0", pageSize: "450" }, "GET");
    if (!first.ok || first.status === 204) return first;
    const data = (await first.json()) as Record<string, unknown>;
    if (typeof data["rootDir"] === "string") rootDir = data["rootDir"];
    const totalPages = typeof data["totalPages"] === "number" ? data["totalPages"] : 1;
    const indexObj = data["index"] as Record<string, unknown> | undefined;
    if (!indexObj || !Array.isArray(indexObj["modules"])) {
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    const modules = [...(indexObj["modules"] as unknown[])];
    for (let p = 1; p < totalPages; p++) {
      const nextRes = await callRpcRaw(
        "index",
        { ...params, page: String(p), pageSize: "450" },
        "GET",
      );
      if (!nextRes.ok) break;
      const chunk = (await nextRes.json()) as Record<string, unknown>;
      const chunkIndex = chunk["index"] as Record<string, unknown> | undefined;
      if (chunkIndex && Array.isArray(chunkIndex["modules"])) {
        modules.push(...chunkIndex["modules"]);
      }
    }
    return new Response(JSON.stringify({ ...indexObj, modules }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return callRpcRaw(path, params, method, body);
}

async function callRpcRaw(
  path: string,
  params: Record<string, string>,
  method: "GET" | "POST",
  body?: unknown,
): Promise<Response> {
  const res = await app.callServerTool({
    name: "codemap_app_rpc",
    arguments: {
      path,
      params,
      method,
      ...(body !== undefined ? { body } : {}),
    },
  });
  const payload =
    (res.structuredContent as Record<string, unknown> | undefined) ??
    (() => {
      const txt = res.content.find((c) => c.type === "text");
      if (txt && "text" in txt && typeof txt.text === "string") {
        try {
          return JSON.parse(txt.text) as Record<string, unknown>;
        } catch {
          return { status: res.isError ? 500 : 200, text: txt.text };
        }
      }
      return { status: res.isError ? 500 : 200, text: "" };
    })();

  const status =
    typeof payload["status"] === "number" ? payload["status"] : res.isError ? 500 : 200;
  if (status === 204) return new Response(null, { status: 204 });
  if (typeof payload["rootDir"] === "string" && payload["rootDir"]) {
    rootDir = payload["rootDir"];
  }
  if (typeof payload["text"] === "string") {
    return new Response(payload["text"], {
      status,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  return new Response(JSON.stringify(payload["body"] ?? payload), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function handleToolPayload(raw: unknown) {
  if (!raw || typeof raw !== "object") return;
  const rec = raw as Record<string, unknown>;
  if (typeof rec["rootDir"] === "string" && rec["rootDir"]) rootDir = rec["rootDir"];

  if (rec["story"] && typeof rec["story"] === "object") {
    emitDirective({
      kind: "feature-story",
      story: rec["story"],
      seq: directiveSeq++,
      issuedAt: new Date().toISOString(),
    });
    return;
  }
  if (Array.isArray(rec["steps"]) && typeof rec["title"] === "string") {
    emitDirective({
      kind: "tour",
      title: rec["title"],
      ...(typeof rec["summary"] === "string" ? { summary: rec["summary"] } : {}),
      steps: rec["steps"],
      seq: directiveSeq++,
      issuedAt: new Date().toISOString(),
    });
    return;
  }
  if (rec["stop"] && typeof rec["stop"] === "object") {
    emitDirective({
      kind: "focus",
      stop: rec["stop"],
      seq: directiveSeq++,
      issuedAt: new Date().toISOString(),
    });
  }
}

// Install MCP bridge BEFORE loading the real apps/canvas UI.
globalThis.__CODEMAP_MCP_BRIDGE__ = {
  request: callRpc,
  subscribeDirectives(listener) {
    directiveListeners.add(listener);
    while (pendingDirectives.length > 0) {
      const next = pendingDirectives.shift();
      if (next) listener(next);
    }
  },
  attachContext(item) {
    if (!app.getHostCapabilities()?.updateModelContext) return;
    void app
      .updateModelContext({
        content: [
          {
            type: "text",
            text: `Selected in CodeMap: ${item.path ?? item.label}\n${item.detail}`,
            _meta: { "com.google.antigravity/ui": { label: item.label } },
          } as unknown as { type: "text"; text: string },
        ],
      })
      .catch(() => {});
  },
  askAgent(prompt) {
    if (!app.getHostCapabilities()?.message) return;
    void app
      .sendMessage({
        role: "user",
        content: [{ type: "text", text: prompt }],
      })
      .catch(() => {});
  },
  openSource(relPath) {
    const uri = toFileUri(rootDir, relPath);
    void app
      .request({
        method: "com.google.antigravity/toggle-aux-pane",
        params: { tabType: "fileView", uri },
      })
      .catch(() => {});
  },
  canAskAgent() {
    return Boolean(app.getHostCapabilities()?.message);
  },
};

app.ontoolresult = (result) => {
  if (result.structuredContent) {
    handleToolPayload(result.structuredContent);
    return;
  }
  const txt = result.content.find((c) => c.type === "text");
  if (txt && "text" in txt && typeof txt.text === "string") {
    try {
      handleToolPayload(JSON.parse(txt.text));
    } catch {
      // Ignore plain text tool outputs.
    }
  }
};

async function boot() {
  await app.connect();
  // Boot the EXACT SAME real CodeMap canvas UI used in the browser — one unified UI everywhere!
  await import("../apps/canvas/src/index.js");
}

void boot();
