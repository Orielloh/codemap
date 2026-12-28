import { App } from "@modelcontextprotocol/ext-apps";

type AtlasMode = "system" | "feature" | "logic" | "tour";
type Orientation = "horizontal" | "vertical";
type LayerKind = "database" | "core" | "agent" | "api" | "ui";

interface SnapshotArea {
  readonly group: string;
  readonly name: string;
  readonly role: string;
  readonly mainModule: string | null;
  readonly summary: string;
  readonly moduleCount: number;
  readonly modules: readonly {
    readonly id: string;
    readonly path: string;
    readonly role: string;
    readonly intent: string;
  }[];
}

interface SnapshotEdge {
  readonly from: string;
  readonly to: string;
  readonly declarations: number;
}

interface CapabilitySummary {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly layers: readonly LayerKind[];
  readonly moduleCount: number;
  readonly seamCount: number;
}

interface AppSnapshot {
  readonly repository: string;
  readonly rootDir: string;
  readonly moduleCount: number;
  readonly areas: readonly SnapshotArea[];
  readonly edges: readonly SnapshotEdge[];
  readonly capabilities: readonly CapabilitySummary[];
}

interface CapabilityModule {
  readonly moduleId: string;
  readonly path: string;
  readonly folder: string;
  readonly layer: LayerKind;
  readonly buildStep: number;
  readonly roleLabel: string;
  readonly narration: string;
}

interface CapabilityEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: "import" | "http" | "ipc" | "process" | "database";
  readonly label: string;
}

interface FeatureStory {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly source: string;
  readonly layers: readonly LayerKind[];
  readonly modules: readonly CapabilityModule[];
  readonly edges: readonly CapabilityEdge[];
  readonly buildFromScratch: boolean;
}

interface LogicNode {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly plainText: string;
}

interface LogicEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string;
}

interface FunctionLogicView {
  readonly id: string;
  readonly name: string;
  readonly params: readonly string[];
  readonly nodes: readonly LogicNode[];
  readonly edges: readonly LogicEdge[];
}

interface ModuleLogicPayload {
  readonly moduleId: string;
  readonly path: string;
  readonly rootDir: string;
  readonly functions: readonly FunctionLogicView[];
}

interface TourStop {
  readonly view: string;
  readonly title: string;
  readonly narration: string;
  readonly target?: string;
  readonly groupKey?: string;
  readonly moduleId?: string;
  readonly symbolId?: string;
}

interface SelectionItem {
  readonly label: string;
  readonly path?: string;
  readonly moduleId?: string;
  readonly detail: string;
  readonly prompt: string;
}

const layerLabels: Record<LayerKind, string> = {
  database: "Database & Schema",
  core: "Core Logic",
  agent: "AI Agent & Workers",
  api: "API & Routes",
  ui: "User Surface",
};

const layerShort: Record<LayerKind, string> = {
  database: "DB",
  core: "CORE",
  agent: "AGENT",
  api: "API",
  ui: "UI",
};

function basename(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function toFileUri(rootDir: string, relPath: string): string {
  const normRoot = rootDir.replaceAll("\\", "/").replace(/\/+$/, "");
  const cleanRel = relPath.replaceAll("\\", "/").replace(/^\/+/, "");
  const joined = `${normRoot}/${cleanRel}`;
  if (/^[A-Za-z]:\//.test(joined)) return `file:///${encodeURI(joined)}`;
  return `file://${encodeURI(joined)}`;
}

// State
let mode: AtlasMode = "system";
let orientation: Orientation = "horizontal";
let darkSurface = false;
let plainEnglish = true;
let snapshot: AppSnapshot | undefined;
let snapshotPromise: Promise<AppSnapshot | undefined> | undefined;
let loadingInitial = true;
let expandedArea: string | undefined;
let activeStory: FeatureStory | undefined;
let buildCursor = 1;
let showAllSteps = false;
let activeLogic: ModuleLogicPayload | undefined;
let activeFnIdx = 0;
let activeTour: { title: string; steps: readonly TourStop[]; index: number } | undefined;
let activeFocusBanner: { title: string; narration: string } | undefined;
let selection: SelectionItem | undefined;
let autoTimer: number | undefined;
let cardBoxes = new Map<string, { x: number; y: number; w: number; h: number }>();
let worldBounds = { w: 800, h: 520 };
let cam = { x: 24, y: 24, scale: 1 };

// DOM Mount
const shell = el("div", "app-shell");
const topbar = el("header", "topbar");
const subbar = el("div", "subbar");
subbar.hidden = true;
const viewport = el("main", "viewport");
const world = el("div", "world");
const zoomBox = el("div", "zoom-box");
const dock = el("footer", "bottom-dock");
viewport.append(world, zoomBox);
shell.append(topbar, subbar, viewport, dock);
document.body.append(shell);

const app = new App({ name: "CodeMap Atlas", version: "0.1.3" }, {}, { autoResize: false });

function stopAuto() {
  if (autoTimer !== undefined) {
    window.clearInterval(autoTimer);
    autoTimer = undefined;
  }
}

function applyTransform(glide = false) {
  world.classList.toggle("gliding", glide);
  world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.scale})`;
  const pct = zoomBox.querySelector<HTMLButtonElement>("[data-zoom-pct]");
  if (pct) pct.textContent = `${Math.round(cam.scale * 100)}%`;
}

function fitWorld(glide = true) {
  const apply = () => {
    const rect = viewport.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;
    const vw = Math.max(240, rect.width - 36);
    const vh = Math.max(220, rect.height - 36);
    const s = Math.max(0.28, Math.min(1.05, Math.min(vw / worldBounds.w, vh / worldBounds.h)));
    cam = {
      scale: s,
      x: Math.round((rect.width - worldBounds.w * s) / 2),
      y: Math.round((rect.height - worldBounds.h * s) / 2),
    };
    applyTransform(glide);
  };
  if (viewport.getBoundingClientRect().width < 40) {
    requestAnimationFrame(apply);
  } else {
    apply();
  }
}

function focusBox(box: { x: number; y: number; w: number; h: number }, preferredScale = 0.96) {
  const rect = viewport.getBoundingClientRect();
  const s = Math.max(0.55, Math.min(preferredScale, (rect.width - 48) / Math.max(box.w + 80, 280)));
  cam = {
    scale: s,
    x: Math.round(rect.width / 2 - (box.x + box.w / 2) * s),
    y: Math.round(rect.height / 2 - (box.y + box.h / 2) * s),
  };
  applyTransform(true);
}

// Pan & Wheel Zoom
let dragging = false;
let dragLast = { x: 0, y: 0 };

viewport.addEventListener("pointerdown", (e) => {
  if ((e.target as HTMLElement).closest("button, .node-card, .logic-card")) return;
  dragging = true;
  dragLast = { x: e.clientX, y: e.clientY };
  viewport.classList.add("dragging");
});
window.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  cam.x += e.clientX - dragLast.x;
  cam.y += e.clientY - dragLast.y;
  dragLast = { x: e.clientX, y: e.clientY };
  applyTransform(false);
});
window.addEventListener("pointerup", () => {
  dragging = false;
  viewport.classList.remove("dragging");
});
viewport.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const rect = viewport.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const nextScale = Math.max(0.25, Math.min(2.2, cam.scale * factor));
    cam.x = mx - ((mx - cam.x) / cam.scale) * nextScale;
    cam.y = my - ((my - cam.y) / cam.scale) * nextScale;
    cam.scale = nextScale;
    applyTransform(false);
  },
  { passive: false },
);

// Host Capabilities & Two-Way Chat Bridge
function canUpdateContext(): boolean {
  return Boolean(app.getHostCapabilities()?.updateModelContext);
}

function canMessageChat(): boolean {
  return Boolean(app.getHostCapabilities()?.message);
}

async function attachContext(item: SelectionItem) {
  selection = item;
  renderDock();
  if (!canUpdateContext()) return;
  try {
    await app.updateModelContext({
      content: [
        {
          type: "text",
          text: `Selected in CodeMap Atlas: ${item.path ?? item.label}\n${item.detail}`,
          _meta: { "com.google.antigravity/ui": { label: item.label } },
        } as unknown as { type: "text"; text: string },
      ],
    });
  } catch {
    // Host declined or lacks updateModelContext on this surface.
  }
}

async function askAgentAbout(prompt: string) {
  if (!canMessageChat()) return;
  try {
    await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: prompt }],
    });
  } catch {
    // Ignore if surface is global / no owning conversation.
  }
}

async function openSourceFile(relPath: string) {
  const root = activeLogic?.rootDir ?? snapshot?.rootDir;
  if (!root) return;
  const uri = toFileUri(root, relPath);
  try {
    await (
      app as unknown as {
        request: (req: unknown, schema?: unknown) => Promise<unknown>;
      }
    ).request({
      method: "com.google.antigravity/toggle-aux-pane",
      params: { tabType: "fileView", uri },
    });
  } catch {
    // Host does not support Antigravity aux-pane fileView extension.
  }
}

// Server Tool RPCs (App-Only Helpers)
async function callAppTool<T>(name: string, args: Record<string, unknown> = {}): Promise<T | null> {
  try {
    const res = await app.callServerTool({ name, arguments: args });
    if (res.isError) return null;
    if (res.structuredContent) return res.structuredContent as T;
    const firstText = res.content.find((c) => c.type === "text");
    if (firstText && "text" in firstText && typeof firstText.text === "string") {
      return JSON.parse(firstText.text) as T;
    }
    return null;
  } catch {
    return null;
  }
}

async function ensureSnapshot(): Promise<AppSnapshot | undefined> {
  if (snapshot) return snapshot;
  if (!snapshotPromise) {
    snapshotPromise = callAppTool<AppSnapshot>("codemap_app_snapshot").then((loaded) => {
      if (loaded) snapshot = loaded;
      snapshotPromise = undefined;
      return snapshot;
    });
  }
  return snapshotPromise;
}

async function openModuleLogic(moduleId: string, functionName?: string) {
  stopAuto();
  const data = await callAppTool<ModuleLogicPayload>("codemap_app_module_logic", { moduleId });
  if (!data) return;
  activeLogic = data;
  activeFnIdx = 0;
  if (functionName) {
    const idx = data.functions.findIndex(
      (f) => f.name.toLowerCase() === functionName.toLowerCase(),
    );
    if (idx >= 0) activeFnIdx = idx;
  }
  mode = "logic";
  renderAll(true);
}

async function openCapabilityById(id: string) {
  stopAuto();
  const story = await callAppTool<FeatureStory>("codemap_app_capability", { id });
  if (!story) return;
  activeStory = story;
  showAllSteps = !story.buildFromScratch;
  buildCursor = story.buildFromScratch ? 1 : story.modules.length;
  mode = "feature";
  renderAll(true);
}

// Render Chrome
function renderTopbar() {
  const brand = el("div", "brand-chip");
  brand.append(el("span", "brand-sq"), snapshot?.repository || "CodeMap");

  const tabs = el("nav", "mode-tabs");
  const items: [AtlasMode, string][] = [
    ["system", "System"],
    ["feature", "Feature"],
    ["logic", "Logic"],
    ["tour", "Tour"],
  ];
  for (const [m, label] of items) {
    const btn = el("button", mode === m ? "mode-tab active" : "mode-tab", label);
    btn.type = "button";
    btn.onclick = async () => {
      stopAuto();
      mode = m;
      if (m === "system") await ensureSnapshot();
      renderAll(true);
    };
    tabs.append(btn);
  }

  const ctrls = el("div", "top-controls");
  const orientBtn = el("button", "ctrl-btn", orientation === "horizontal" ? "⇄ H" : "⇅ V");
  orientBtn.type = "button";
  orientBtn.title = "Switch Horizontal / Vertical layout for side-pane width";
  orientBtn.onclick = () => {
    orientation = orientation === "horizontal" ? "vertical" : "horizontal";
    renderAll(true);
  };
  const fitBtn = el("button", "ctrl-btn", "Fit");
  fitBtn.type = "button";
  fitBtn.onclick = () => fitWorld(true);
  const themeBtn = el("button", "ctrl-btn", darkSurface ? "☀ Light" : "☾ Dark");
  themeBtn.type = "button";
  themeBtn.title = "Switch between light drafting paper and dark surface";
  themeBtn.onclick = () => {
    darkSurface = !darkSurface;
    if (darkSurface) document.documentElement.dataset["atlasTheme"] = "dark";
    else delete document.documentElement.dataset["atlasTheme"];
    renderTopbar();
  };
  ctrls.append(orientBtn, fitBtn, themeBtn);

  topbar.replaceChildren(brand, tabs, ctrls);

  const zOut = el("button", "", "−");
  zOut.type = "button";
  zOut.onclick = () => {
    cam.scale = Math.max(0.25, cam.scale * 0.85);
    applyTransform(true);
  };
  const zPct = el("button", "", `${Math.round(cam.scale * 100)}%`);
  zPct.type = "button";
  zPct.dataset["zoomPct"] = "1";
  zPct.onclick = () => fitWorld(true);
  const zIn = el("button", "", "+");
  zIn.type = "button";
  zIn.onclick = () => {
    cam.scale = Math.min(2.2, cam.scale * 1.18);
    applyTransform(true);
  };
  zoomBox.replaceChildren(zOut, zPct, zIn);
}

function renderSubbar() {
  subbar.replaceChildren();
  if (mode === "system" && snapshot?.capabilities.length) {
    subbar.hidden = false;
    subbar.append(el("span", "sub-label", "Product Features"));
    for (const cap of snapshot.capabilities.slice(0, 10)) {
      const btn = el(
        "button",
        activeStory?.id === cap.id ? "pill-btn active" : "pill-btn",
        cap.title,
      );
      btn.type = "button";
      btn.onclick = () => void openCapabilityById(cap.id);
      subbar.append(btn);
    }
    return;
  }
  if (mode === "logic" && activeLogic) {
    subbar.hidden = false;
    subbar.append(el("span", "sub-label", basename(activeLogic.path)));
    activeLogic.functions.forEach((fn, i) => {
      const btn = el("button", i === activeFnIdx ? "pill-btn active" : "pill-btn", `${fn.name}()`);
      btn.type = "button";
      btn.onclick = () => {
        activeFnIdx = i;
        renderAll(true);
      };
      subbar.append(btn);
    });
    const plainBtn = el("button", plainEnglish ? "pill-btn active" : "pill-btn", "Plain English");
    plainBtn.type = "button";
    plainBtn.onclick = () => {
      plainEnglish = !plainEnglish;
      renderAll(false);
    };
    subbar.append(plainBtn);
    return;
  }
  subbar.hidden = true;
}

// Render Mode 1: System Map
function renderSystemCanvas() {
  world.replaceChildren();
  cardBoxes = new Map();
  if (loadingInitial && !snapshot) {
    const empty = el("div", "empty-state");
    empty.append(
      el("strong", "", "Loading CodeMap Atlas…"),
      el("span", "", "Indexing repository structure and architectural links."),
    );
    world.append(empty);
    worldBounds = { w: 420, h: 200 };
    return;
  }
  if (!snapshot || snapshot.areas.length === 0) {
    const empty = el("div", "empty-state");
    empty.append(
      el("strong", "", "No repository indexed yet"),
      el(
        "span",
        "",
        "Ask your agent to call codemap_open_workspace({ path: '<your-repo>' }) or run codemap_feature_story.",
      ),
    );
    world.append(empty);
    worldBounds = { w: 460, h: 260 };
    return;
  }

  const areas = snapshot.areas;
  const cols =
    orientation === "horizontal" ? Math.min(3, Math.max(1, Math.ceil(Math.sqrt(areas.length)))) : 1;
  const cardW = 264;
  const cardH = 128;
  const gapX = 56;
  const gapY = 28;
  const pad = 36;

  areas.forEach((area, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (cardW + gapX);
    const y = pad + row * (cardH + gapY);
    cardBoxes.set(area.group, { x, y, w: cardW, h: cardH });
  });

  const rows = Math.ceil(areas.length / cols);
  const totalW = pad * 2 + cols * cardW + Math.max(0, cols - 1) * gapX;
  const totalH = pad * 2 + rows * cardH + Math.max(0, rows - 1) * gapY;
  worldBounds = { w: totalW, h: totalH };

  // Supply edges between areas
  const svg = svgEl("svg", {
    class: "edges-svg",
    width: totalW,
    height: totalH,
    viewBox: `0 0 ${totalW} ${totalH}`,
  });
  for (const edge of snapshot.edges) {
    const a = cardBoxes.get(edge.to); // provider -> consumer supply direction
    const b = cardBoxes.get(edge.from);
    if (!a || !b) continue;
    const x1 = a.x + a.w / 2;
    const y1 = a.y + a.h / 2;
    const x2 = b.x + b.w / 2;
    const y2 = b.y + b.h / 2;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2 - 22;
    svg.append(
      svgEl("path", { class: "edge-path", d: `M ${x1} ${y1} Q ${mx} ${my}, ${x2} ${y2}` }),
    );
  }
  world.append(svg);

  for (const area of areas) {
    const box = cardBoxes.get(area.group);
    if (!box) continue;
    const card = el("div", expandedArea === area.group ? "node-card selected" : "node-card");
    card.dataset["areaGroup"] = area.group;
    card.style.left = `${box.x}px`;
    card.style.top = `${box.y}px`;
    card.style.width = `${box.w}px`;
    card.style.height = `${box.h}px`;

    const top = el("div", "node-top");
    top.append(el("span", "step-sq", `${area.moduleCount}`), el("strong", "node-name", area.name));
    const sub = el("div", "node-sub", `${area.role} · ${area.group}`);
    const note = el("div", "node-note", area.summary);
    const acts = el("div", "node-actions");
    const firstMod = area.modules[0];
    if (firstMod) {
      const logicBtn = el("button", "mini-btn", "Logic →");
      logicBtn.type = "button";
      logicBtn.onclick = (e) => {
        e.stopPropagation();
        void openModuleLogic(firstMod.id);
      };
      acts.append(logicBtn);
    }
    card.append(top, sub, note, acts);
    card.onclick = () => {
      expandedArea = area.group;
      for (const node of world.querySelectorAll<HTMLElement>(".node-card[data-area-group]")) {
        node.classList.toggle("selected", node.dataset["areaGroup"] === area.group);
      }
      void attachContext({
        label: area.name,
        ...(area.mainModule ? { path: area.mainModule } : {}),
        detail: `${area.role} (${area.moduleCount} files): ${area.summary}`,
        prompt: `Explain the architecture and responsibilities of ${area.group} (${area.name}) in CodeMap.`,
      });
    };
    world.append(card);
  }
}

// Render Mode 2: Cross-Service Feature Builder (DB -> Core -> Agent -> API -> UI)
function renderFeatureCanvas(glideToStep = false) {
  world.replaceChildren();
  cardBoxes = new Map();
  if (!activeStory?.modules.length) {
    const empty = el("div", "empty-state");
    empty.append(
      el("strong", "", "No Product Feature loaded yet"),
      el(
        "span",
        "",
        "Pick a Product Feature above, or ask your agent to call codemap_feature_story for any feature.",
      ),
    );
    world.append(empty);
    worldBounds = { w: 460, h: 260 };
    return;
  }

  const story = activeStory;
  const limit = showAllSteps ? story.modules.length : buildCursor;
  const builtIds = new Set(
    story.modules.filter((m) => m.buildStep <= limit).map((m) => m.moduleId),
  );
  const currentMod = story.modules[Math.max(0, Math.min(limit - 1, story.modules.length - 1))];

  const layers = story.layers.length ? story.layers : (["core"] as readonly LayerKind[]);
  const byLayer = new Map<LayerKind, CapabilityModule[]>();
  for (const l of layers) byLayer.set(l, []);
  for (const m of story.modules) {
    const arr = byLayer.get(m.layer) ?? [];
    arr.push(m);
    byLayer.set(m.layer, arr);
  }

  const cardW = 256;
  const cardH = 118;
  const pad = 32;
  let totalW = 0;
  let totalH = 0;

  if (orientation === "horizontal") {
    const colGap = 68;
    const rowGap = 18;
    let maxRows = 1;
    for (const list of byLayer.values()) maxRows = Math.max(maxRows, list.length);
    totalW = pad * 2 + layers.length * cardW + Math.max(0, layers.length - 1) * colGap;
    totalH = 88 + maxRows * (cardH + rowGap) + 44;

    layers.forEach((layer, colIdx) => {
      const x = pad + colIdx * (cardW + colGap);
      const band = el("div", "layer-band");
      band.style.left = `${x - 10}px`;
      band.style.top = "24px";
      band.style.width = `${cardW + 20}px`;
      band.style.height = `${totalH - 42}px`;
      const head = el("div", "layer-head");
      head.append(el("span", `layer-tag ${layer}`, layerShort[layer]), layerLabels[layer]);
      band.append(head);
      world.append(band);

      (byLayer.get(layer) ?? []).forEach((mod, r) => {
        cardBoxes.set(mod.moduleId, { x, y: 74 + r * (cardH + rowGap), w: cardW, h: cardH });
      });
    });
  } else {
    // Vertical stacked layers — zero squeezing on narrow side panes!
    const rowGap = 24;
    const cardGap = 16;
    let maxCols = 1;
    for (const list of byLayer.values()) maxCols = Math.max(maxCols, list.length);
    totalW = pad * 2 + maxCols * cardW + Math.max(0, maxCols - 1) * cardGap;
    let cursorY = 24;

    for (const layer of layers) {
      const mods = byLayer.get(layer) ?? [];
      const bandH = 44 + cardH + 18;
      const band = el("div", "layer-band");
      band.style.left = `${pad - 10}px`;
      band.style.top = `${cursorY}px`;
      band.style.width = `${Math.max(cardW + 20, totalW - pad * 2 + 20)}px`;
      band.style.height = `${bandH}px`;
      const head = el("div", "layer-head");
      head.append(el("span", `layer-tag ${layer}`, layerShort[layer]), layerLabels[layer]);
      band.append(head);
      world.append(band);

      mods.forEach((mod, c) => {
        cardBoxes.set(mod.moduleId, {
          x: pad + c * (cardW + cardGap),
          y: cursorY + 42,
          w: cardW,
          h: cardH,
        });
      });
      cursorY += bandH + rowGap;
    }
    totalH = cursorY + 24;
  }

  worldBounds = { w: totalW, h: totalH };

  // Edges (solid imports + dashed HTTP / DB / IPC / Worker seams)
  const svg = svgEl("svg", {
    class: "edges-svg",
    width: totalW,
    height: totalH,
    viewBox: `0 0 ${totalW} ${totalH}`,
  });
  for (const edge of story.edges) {
    const a = cardBoxes.get(edge.from);
    const b = cardBoxes.get(edge.to);
    if (!a || !b) continue;
    const built = builtIds.has(edge.from) && builtIds.has(edge.to);
    let d: string;
    let lx: number;
    let ly: number;
    if (orientation === "horizontal") {
      const ltr = a.x < b.x;
      const x1 = ltr ? a.x + a.w : a.x;
      const x2 = ltr ? b.x : b.x + b.w;
      const y1 = a.y + a.h / 2;
      const y2 = b.y + b.h / 2;
      const mid = (x1 + x2) / 2;
      d = `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
      lx = mid;
      ly = (y1 + y2) / 2 - 6;
    } else {
      const x1 = a.x + a.w / 2;
      const y1 = a.y + a.h;
      const x2 = b.x + b.w / 2;
      const y2 = b.y;
      const midY = (y1 + y2) / 2;
      d = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
      lx = (x1 + x2) / 2;
      ly = midY - 5;
    }
    svg.append(
      svgEl("path", {
        class: `edge-path kind-${edge.kind}${built ? "" : " dim"}`,
        d,
      }),
    );
    if (edge.kind !== "import") {
      const txt = svgEl("text", { class: "edge-label", x: lx, y: ly });
      txt.textContent = edge.label.slice(0, 26);
      svg.append(txt);
    }
  }
  world.append(svg);

  // Module cards
  for (const mod of story.modules) {
    const box = cardBoxes.get(mod.moduleId);
    if (!box) continue;
    const isCurrent = !showAllSteps && currentMod?.moduleId === mod.moduleId;
    const isUpcoming = mod.buildStep > limit;
    const card = el(
      "div",
      `node-card${isCurrent ? " current" : ""}${isUpcoming ? " upcoming" : ""}${selection?.moduleId === mod.moduleId ? " selected" : ""}`,
    );
    card.style.left = `${box.x}px`;
    card.style.top = `${box.y}px`;
    card.style.width = `${box.w}px`;
    card.style.height = `${box.h}px`;

    const top = el("div", "node-top");
    top.append(
      el("span", "step-sq", `#${mod.buildStep}`),
      el("strong", "node-name", basename(mod.path)),
    );
    const sub = el("div", "node-sub", mod.folder);
    const note = el("div", "node-note", mod.narration);
    const acts = el("div", "node-actions");
    const logicBtn = el("button", "mini-btn", "Logic →");
    logicBtn.type = "button";
    logicBtn.onclick = (e) => {
      e.stopPropagation();
      void openModuleLogic(mod.moduleId);
    };
    const srcBtn = el("button", "mini-btn", "Source");
    srcBtn.type = "button";
    srcBtn.onclick = (e) => {
      e.stopPropagation();
      void openSourceFile(mod.path);
    };
    acts.append(logicBtn, srcBtn);
    card.append(top, sub, note, acts);
    card.onclick = () => {
      stopAuto();
      showAllSteps = false;
      buildCursor = mod.buildStep;
      void attachContext({
        label: basename(mod.path),
        path: mod.path,
        moduleId: mod.moduleId,
        detail: `Step #${mod.buildStep} (${layerLabels[mod.layer]}): ${mod.narration}`,
        prompt: `Explain ${mod.path} in the "${story.title}" feature and how it connects to upstream and downstream layers.`,
      });
      renderFeatureCanvas(false);
      renderDock();
    };
    world.append(card);
  }

  if (glideToStep && !showAllSteps && currentMod) {
    const box = cardBoxes.get(currentMod.moduleId);
    if (box) focusBox(box, 0.94);
  }
}

// Render Mode 3: Plain-English Function Logic Flowchart (Top-to-Bottom)
function renderLogicCanvas() {
  world.replaceChildren();
  cardBoxes = new Map();
  const fn = activeLogic?.functions[activeFnIdx];
  if (!activeLogic || !fn) {
    const empty = el("div", "empty-state");
    empty.append(
      el("strong", "", "No function flowchart selected"),
      el(
        "span",
        "",
        "Click Logic → on any module card to view its Plain-English decision flowchart.",
      ),
    );
    world.append(empty);
    worldBounds = { w: 440, h: 240 };
    return;
  }

  const cardW = 310;
  const cardH = 62;
  const gapY = 24;
  const padX = 48;
  const padY = 28;
  const totalW = cardW + padX * 2;
  const totalH = padY * 2 + fn.nodes.length * (cardH + gapY);
  worldBounds = { w: totalW, h: totalH };

  fn.nodes.forEach((n, idx) => {
    cardBoxes.set(n.id, { x: padX, y: padY + idx * (cardH + gapY), w: cardW, h: cardH });
  });

  const svg = svgEl("svg", {
    class: "edges-svg",
    width: totalW,
    height: totalH,
    viewBox: `0 0 ${totalW} ${totalH}`,
  });
  for (const edge of fn.edges) {
    const a = cardBoxes.get(edge.from);
    const b = cardBoxes.get(edge.to);
    if (!a || !b) continue;
    const x1 = a.x + a.w / 2;
    const y1 = a.y + a.h;
    const x2 = b.x + b.w / 2;
    const y2 = b.y;
    svg.append(svgEl("path", { class: "edge-path", d: `M ${x1} ${y1} L ${x2} ${y2}` }));
    if (edge.label) {
      const t = svgEl("text", { class: "edge-label", x: x1 + 26, y: (y1 + y2) / 2 + 3 });
      t.textContent = edge.label;
      svg.append(t);
    }
  }
  world.append(svg);

  for (const n of fn.nodes) {
    const box = cardBoxes.get(n.id);
    if (!box) continue;
    const card = el("div", `logic-card kind-${n.kind}`);
    card.style.left = `${box.x}px`;
    card.style.top = `${box.y}px`;
    card.style.width = `${box.w}px`;
    card.style.minHeight = `${box.h}px`;
    card.append(
      el("span", "logic-kind", n.kind),
      el("span", "logic-text", plainEnglish ? n.plainText : n.label),
    );
    card.onclick = () => {
      void attachContext({
        label: `${fn.name}() · ${n.kind}`,
        path: activeLogic?.path,
        moduleId: activeLogic?.moduleId,
        detail: `${fn.name}() in ${activeLogic?.path} — ${n.plainText}`,
        prompt: `Explain this step in ${fn.name}() (${activeLogic?.path}): "${n.plainText}"`,
      });
    };
    world.append(card);
  }
}

// Render Bottom Dock (Stepper + Agent Narration + Context Actions)
function renderDock() {
  dock.replaceChildren();

  // Feature Builder Stepper
  if (mode === "feature" && activeStory?.modules.length) {
    const total = activeStory.modules.length;
    const curIdx = Math.max(0, Math.min(total - 1, (showAllSteps ? total : buildCursor) - 1));
    const mod = activeStory.modules[curIdx];
    const row1 = el("div", "dock-row");
    const head = el("div", "dock-head");
    head.append(
      el(
        "span",
        "dock-badge live",
        showAllSteps ? `ALL ${total}` : `STEP ${buildCursor} / ${total}`,
      ),
      el(
        "strong",
        "dock-title",
        mod ? `${activeStory.title} · ${basename(mod.path)}` : activeStory.title,
      ),
    );
    const acts = el("div", "dock-actions");
    const prev = el("button", "dock-btn", "← Prev");
    prev.type = "button";
    prev.disabled = !showAllSteps && buildCursor <= 1;
    prev.onclick = () => {
      stopAuto();
      showAllSteps = false;
      buildCursor = Math.max(1, buildCursor - 1);
      renderFeatureCanvas(true);
      renderDock();
    };
    const autoBtn = el(
      "button",
      autoTimer ? "dock-btn primary" : "dock-btn",
      autoTimer ? "Pause" : "Auto-Build",
    );
    autoBtn.type = "button";
    autoBtn.onclick = () => {
      if (autoTimer !== undefined) {
        stopAuto();
        renderDock();
        return;
      }
      showAllSteps = false;
      if (buildCursor >= total) buildCursor = 1;
      renderFeatureCanvas(true);
      autoTimer = window.setInterval(() => {
        if (!activeStory || buildCursor >= activeStory.modules.length) {
          stopAuto();
          renderDock();
          return;
        }
        buildCursor += 1;
        renderFeatureCanvas(true);
        renderDock();
      }, 3200);
      renderDock();
    };
    const next = el("button", "dock-btn primary", "Next →");
    next.type = "button";
    next.disabled = !showAllSteps && buildCursor >= total;
    next.onclick = () => {
      stopAuto();
      showAllSteps = false;
      buildCursor = Math.min(total, buildCursor + 1);
      renderFeatureCanvas(true);
      renderDock();
    };
    const allBtn = el("button", "dock-btn", showAllSteps ? "Build from 0" : "Show All");
    allBtn.type = "button";
    allBtn.onclick = () => {
      stopAuto();
      showAllSteps = !showAllSteps;
      if (!showAllSteps) buildCursor = 1;
      renderFeatureCanvas(!showAllSteps);
      if (showAllSteps) fitWorld(true);
      renderDock();
    };
    acts.append(prev, autoBtn, next, allBtn);
    row1.append(head, acts);
    dock.append(row1);
    if (mod?.narration) dock.append(el("p", "dock-narration", mod.narration));
  } else if (mode === "tour" && activeTour?.steps.length) {
    const step = activeTour.steps[activeTour.index];
    const row1 = el("div", "dock-row");
    const head = el("div", "dock-head");
    head.append(
      el("span", "dock-badge live", `TOUR ${activeTour.index + 1} / ${activeTour.steps.length}`),
      el("strong", "dock-title", step?.title || activeTour.title),
    );
    const acts = el("div", "dock-actions");
    const prev = el("button", "dock-btn", "← Prev");
    prev.type = "button";
    prev.disabled = activeTour.index === 0;
    prev.onclick = () => void goToTourStep((activeTour?.index ?? 0) - 1);
    const next = el("button", "dock-btn primary", "Next →");
    next.type = "button";
    next.disabled = activeTour.index >= activeTour.steps.length - 1;
    next.onclick = () => void goToTourStep((activeTour?.index ?? 0) + 1);
    acts.append(prev, next);
    row1.append(head, acts);
    dock.append(row1);
    if (step?.narration) dock.append(el("p", "dock-narration", step.narration));
  } else if (activeFocusBanner) {
    const row1 = el("div", "dock-row");
    const head = el("div", "dock-head");
    head.append(
      el("span", "dock-badge live", "AGENT LIVE"),
      el("strong", "dock-title", activeFocusBanner.title),
    );
    row1.append(head);
    dock.append(row1);
    if (activeFocusBanner.narration) {
      dock.append(el("p", "dock-narration", activeFocusBanner.narration));
    }
  }

  // Context-First Selection Action Bar (Ask Agent + Open Source)
  if (selection) {
    const selRow = el("div", "dock-row");
    const selHead = el("div", "dock-head");
    selHead.append(
      el("span", "dock-badge", canUpdateContext() ? "IN CONTEXT" : "SELECTED"),
      el("span", "dock-title", selection.path || selection.label),
    );
    const selActs = el("div", "dock-actions");
    if (canMessageChat()) {
      const askBtn = el("button", "dock-btn accent", "Ask Agent");
      askBtn.type = "button";
      askBtn.onclick = () => {
        if (selection) void askAgentAbout(selection.prompt);
      };
      selActs.append(askBtn);
    }
    if (selection.path) {
      const srcPath = selection.path;
      const openBtn = el("button", "dock-btn", "Open Source");
      openBtn.type = "button";
      openBtn.onclick = () => void openSourceFile(srcPath);
      selActs.append(openBtn);
    }
    selRow.append(selHead, selActs);
    dock.append(selRow);
  } else if (dock.childElementCount === 0) {
    const idle = el("div", "dock-row");
    idle.append(
      el(
        "span",
        "dock-narration",
        "Click any node to attach context to your next message, drag to pan, or switch ⇄ H / ⇅ V layout.",
      ),
    );
    dock.append(idle);
  }
}

async function goToTourStep(idx: number) {
  if (!activeTour?.steps.length) return;
  activeTour.index = Math.max(0, Math.min(activeTour.steps.length - 1, idx));
  const stop = activeTour.steps[activeTour.index];
  if (!stop) return;
  if (stop.view === "logic" && stop.moduleId) {
    const fnName = stop.symbolId?.includes("#") ? stop.symbolId.split("#")[1] : undefined;
    await openModuleLogic(stop.moduleId, fnName);
    mode = "tour";
    renderLogicCanvas();
    renderTopbar();
    renderSubbar();
    renderDock();
    fitWorld(true);
    return;
  }
  if (stop.view === "feature" && stop.target) {
    const story = await callAppTool<FeatureStory>("codemap_app_capability", { query: stop.target });
    if (story) {
      activeStory = story;
      showAllSteps = true;
      renderFeatureCanvas(false);
      renderTopbar();
      renderSubbar();
      renderDock();
      fitWorld(true);
      return;
    }
  }
  await ensureSnapshot();
  expandedArea = stop.groupKey;
  renderSystemCanvas();
  renderTopbar();
  renderSubbar();
  renderDock();
  if (stop.groupKey && cardBoxes.has(stop.groupKey)) {
    const box = cardBoxes.get(stop.groupKey);
    if (box) focusBox(box, 1.0);
  } else {
    fitWorld(true);
  }
}

function renderAll(refit = false) {
  renderTopbar();
  renderSubbar();
  if (mode === "system") {
    renderSystemCanvas();
    if (refit) fitWorld(false);
  } else if (mode === "feature") {
    renderFeatureCanvas(!showAllSteps);
    if (refit && showAllSteps) fitWorld(false);
  } else if (mode === "logic") {
    renderLogicCanvas();
    if (refit) fitWorld(false);
  } else if (mode === "tour") {
    renderSystemCanvas();
    if (refit) fitWorld(false);
  }
  renderDock();
}

// Handle incoming tool results from host (codemap_feature_story, codemap_tour, codemap_focus, codemap_open_atlas)
async function handleToolPayload(raw: unknown) {
  if (!raw || typeof raw !== "object") return;
  const rec = raw as Record<string, unknown>;

  if (rec["story"] && typeof rec["story"] === "object") {
    activeStory = rec["story"] as FeatureStory;
    showAllSteps = !activeStory.buildFromScratch;
    buildCursor = activeStory.buildFromScratch ? 1 : activeStory.modules.length;
    mode = "feature";
    void ensureSnapshot().then(() => renderTopbar());
    renderAll(true);
    return;
  }

  if (Array.isArray(rec["steps"]) && typeof rec["title"] === "string") {
    activeTour = {
      title: rec["title"],
      steps: rec["steps"] as TourStop[],
      index: 0,
    };
    mode = "tour";
    await goToTourStep(0);
    return;
  }

  if (rec["stop"] && typeof rec["stop"] === "object") {
    const stop = rec["stop"] as TourStop;
    activeFocusBanner = { title: stop.title, narration: stop.narration };
    if (stop.view === "logic" && stop.moduleId) {
      const fnName = stop.symbolId?.includes("#") ? stop.symbolId.split("#")[1] : undefined;
      await openModuleLogic(stop.moduleId, fnName);
      return;
    }
    if (stop.view === "feature" && stop.target) {
      const story = await callAppTool<FeatureStory>("codemap_app_capability", {
        query: stop.target,
      });
      if (story) {
        activeStory = story;
        showAllSteps = true;
        mode = "feature";
        renderAll(true);
        return;
      }
    }
    await ensureSnapshot();
    expandedArea = stop.groupKey;
    mode = "system";
    renderAll(true);
    return;
  }

  if (Array.isArray(rec["areas"])) {
    snapshot = rec as unknown as AppSnapshot;
    mode = "system";
    renderAll(true);
    return;
  }

  // Fallback for empty entrypoint launch `{}`
  await ensureSnapshot();
  mode = "system";
  renderAll(true);
}

// Register handlers BEFORE connect() so no initial notification is missed!
app.ontoolinput = () => {
  // Keep UI completely stable while tool arguments stream in; render once result arrives.
};

app.ontoolresult = (result) => {
  loadingInitial = false;
  if (result.structuredContent) {
    void handleToolPayload(result.structuredContent);
    return;
  }
  const firstText = result.content.find((c) => c.type === "text");
  if (firstText && "text" in firstText && typeof firstText.text === "string") {
    try {
      void handleToolPayload(JSON.parse(firstText.text));
    } catch {
      void ensureSnapshot().then(() => renderAll(true));
    }
  }
};

async function boot() {
  // Always open on Swiss architectural light drafting paper (#F4F3EE); users can toggle Dark anytime.
  delete document.documentElement.dataset["atlasTheme"];
  // Auto-adapt orientation when initially mounted in a narrow side pane.
  if (window.innerWidth < 680) orientation = "vertical";
  renderTopbar();
  renderSystemCanvas();
  renderDock();
  await app.connect();
  if (!snapshot && !activeStory && !activeTour && !activeLogic) {
    await ensureSnapshot();
    loadingInitial = false;
    renderAll(true);
  }
}

void boot();
