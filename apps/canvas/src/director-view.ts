import type { ProductCapabilityMap } from "@codemap/air";
import { button, el } from "./dom.js";
import { getMcpBridge } from "./mcp-bridge.js";

export type DirectorView =
  "world" | "area" | "folder" | "module" | "logic" | "feature" | "diff" | "blueprint";

export interface DirectorStop {
  readonly view: DirectorView;
  readonly title: string;
  readonly narration: string;
  readonly target?: string;
  readonly groupKey?: string;
  readonly moduleId?: string;
  readonly symbolId?: string;
  readonly featureQuery?: string;
  readonly plainEnglish?: boolean;
}

export type CanvasDirective =
  | {
      readonly kind: "workspace";
      readonly seq: number;
      readonly issuedAt: string;
      readonly rootDir: string;
      readonly config?: string;
    }
  | {
      readonly kind: "focus";
      readonly seq: number;
      readonly issuedAt: string;
      readonly rootDir?: string;
      readonly stop: DirectorStop;
    }
  | {
      readonly kind: "tour";
      readonly seq: number;
      readonly issuedAt: string;
      readonly rootDir?: string;
      readonly title: string;
      readonly summary?: string;
      readonly steps: readonly DirectorStop[];
    }
  | {
      readonly kind: "feature-story";
      readonly seq: number;
      readonly issuedAt: string;
      readonly rootDir?: string;
      readonly story: ProductCapabilityMap;
    };

export interface DirectorHost {
  readonly executeStop: (stop: DirectorStop, rootDir?: string) => void;
  readonly openFeatureStory: (story: ProductCapabilityMap, rootDir?: string) => void;
  readonly syncWorkspace?: (rootDir: string) => void;
}

/**
 * Floating on-canvas Agent Director dock driven by real-time SSE directives
 * from `codemap_focus` and `codemap_tour` MCP tools.
 */
export function agentDirector(host: DirectorHost) {
  let root: HTMLElement | undefined;
  let activeDirective: CanvasDirective | undefined;
  let stepIndex = 0;
  let autoPlayTimer: number | undefined;
  let lastSeq = 0;

  function stopAutoPlay() {
    if (autoPlayTimer !== undefined) {
      window.clearInterval(autoPlayTimer);
      autoPlayTimer = undefined;
    }
  }

  function ensureDock(): HTMLElement {
    if (root) return root;
    root = el("aside", "agent-director-dock");
    root.setAttribute("aria-label", "Live Agent Tour");
    root.hidden = true;
    document.body.append(root);
    return root;
  }

  function currentStops(): readonly DirectorStop[] {
    if (
      !activeDirective ||
      activeDirective.kind === "feature-story" ||
      activeDirective.kind === "workspace"
    ) {
      return [];
    }
    return activeDirective.kind === "focus" ? [activeDirective.stop] : activeDirective.steps;
  }

  function goToStep(nextIndex: number) {
    const stops = currentStops();
    if (!stops.length) return;
    stepIndex = Math.max(0, Math.min(stops.length - 1, nextIndex));
    const stop = stops[stepIndex];
    if (stop) host.executeStop(stop, activeDirective?.rootDir);
    render();
  }

  function dismiss() {
    stopAutoPlay();
    activeDirective = undefined;
    if (root) root.hidden = true;
  }

  function toggleAutoPlay() {
    if (autoPlayTimer !== undefined) {
      stopAutoPlay();
      render();
      return;
    }
    const stops = currentStops();
    if (stops.length <= 1) return;
    autoPlayTimer = window.setInterval(() => {
      if (stepIndex + 1 < stops.length) {
        goToStep(stepIndex + 1);
      } else {
        stopAutoPlay();
        render();
      }
    }, 5500);
    render();
  }

  function render() {
    const dock = ensureDock();
    const stops = currentStops();
    if (!activeDirective || !stops.length) {
      dock.hidden = true;
      return;
    }
    const stop = stops[stepIndex] ?? stops[0];
    if (!stop) return;
    dock.hidden = false;

    const header = el("div", "director-head");
    const badge = el("span", "director-badge");
    badge.append(el("span", "director-pulse"), "AGENT LIVE");
    const meta = el(
      "span",
      "director-meta",
      activeDirective.kind === "tour"
        ? `${activeDirective.title} · Step ${stepIndex + 1} / ${stops.length}`
        : `Focus · ${stop.view.toUpperCase()}`,
    );
    const closeBtn = button("×", dismiss, "director-close");
    closeBtn.title = "Dismiss agent overlay";
    header.append(badge, meta, closeBtn);

    const body = el("div", "director-body");
    body.append(el("strong", "director-title", stop.title));
    if (stop.narration) {
      body.append(el("p", "director-narration", stop.narration));
    }

    const footer = el("div", "director-controls");
    if (stops.length > 1) {
      const prevBtn = button("← Prev", () => goToStep(stepIndex - 1), "director-btn");
      prevBtn.disabled = stepIndex === 0;
      const playBtn = button(
        autoPlayTimer !== undefined ? "Pause" : "Auto-Play",
        toggleAutoPlay,
        autoPlayTimer !== undefined ? "director-btn active" : "director-btn",
      );
      const nextBtn = button("Next →", () => goToStep(stepIndex + 1), "director-btn primary");
      nextBtn.disabled = stepIndex >= stops.length - 1;
      footer.append(prevBtn, playBtn, nextBtn);
    } else {
      const refly = button("Re-center", () => goToStep(0), "director-btn primary");
      footer.append(refly);
    }

    dock.replaceChildren(header, body, footer);
  }

  function applyDirective(directive: CanvasDirective) {
    if (directive.seq <= lastSeq) return;
    lastSeq = directive.seq;
    stopAutoPlay();
    if (directive.kind === "workspace") {
      activeDirective = undefined;
      if (root) root.hidden = true;
      host.syncWorkspace?.(directive.rootDir);
      return;
    }
    if (directive.kind === "feature-story") {
      activeDirective = undefined;
      if (root) root.hidden = true;
      host.openFeatureStory(directive.story, directive.rootDir);
      return;
    }
    activeDirective = directive;
    stepIndex = 0;
    goToStep(0);
  }

  function connect() {
    const bridge = getMcpBridge();
    if (bridge) {
      bridge.subscribeDirectives((raw) => {
        if (raw && typeof raw === "object" && "kind" in raw) {
          applyDirective(raw as CanvasDirective);
        }
      });
      return;
    }
    if (typeof EventSource === "undefined") return;
    const source = new EventSource("/agent/events");
    source.addEventListener("directive", (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent<string>).data) as CanvasDirective;
        if (parsed && typeof parsed === "object" && "kind" in parsed) {
          applyDirective(parsed);
        }
      } catch {
        // Ignore malformed event payloads.
      }
    });
  }

  window.addEventListener("keydown", (event) => {
    if (!activeDirective || !root || root.hidden) return;
    const tag = (event.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (event.key === "ArrowRight") {
      const stops = currentStops();
      if (stepIndex + 1 < stops.length) {
        event.preventDefault();
        goToStep(stepIndex + 1);
      }
    } else if (event.key === "ArrowLeft") {
      if (stepIndex > 0) {
        event.preventDefault();
        goToStep(stepIndex - 1);
      }
    } else if (event.key === "Escape") {
      dismiss();
    }
  });

  return { connect, applyDirective, dismiss };
}
