import { button, el, get } from "./dom.js";

export interface ExportContext {
  readonly viewLabel: string;
  readonly slug: string;
  readonly markdown: string;
  readonly svg: () => string;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function clipText(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = el("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}

/**
 * Serializes the live positioned `#world` elements (folder frames, swimlanes, cards,
 * logic flowcharts, and wires) into a crisp, self-contained native SVG that works in
 * GitHub, Notion, Figma, and clean 2x PNG rasterization with zero canvas tainting.
 */
export function snapshotWorldSvg(
  world: HTMLElement,
  title: string,
  subtitle: string,
  darkTheme = false,
): string {
  const items = [
    ...world.querySelectorAll<HTMLElement>(
      ".folder-boundary, .world-parent-frame, .world-region, .evo-lane, .node, .world-file, .fn-card, .logic-node, .feature-stage, .evo-col-head",
    ),
  ];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const rectOf = (elNode: HTMLElement) => {
    const x = Number.parseFloat(elNode.style.left) || 0;
    const y = Number.parseFloat(elNode.style.top) || 0;
    const w = Number.parseFloat(elNode.style.width) || elNode.offsetWidth || 240;
    const h =
      Number.parseFloat(elNode.style.height) ||
      Number.parseFloat(elNode.style.minHeight) ||
      elNode.offsetHeight ||
      64;
    return { x, y, w, h };
  };

  for (const item of items) {
    const r = rectOf(item);
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  const wiresEl = world.querySelector<SVGSVGElement>(".wires");
  if (wiresEl) {
    try {
      const wb = wiresEl.getBBox();
      if (wb.width > 0 || wb.height > 0) {
        minX = Math.min(minX, wb.x);
        minY = Math.min(minY, wb.y);
        maxX = Math.max(maxX, wb.x + wb.width);
        maxY = Math.max(maxY, wb.y + wb.height);
      }
    } catch {
      // Ignore if SVG is not laid out
    }
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 640;
    maxY = 360;
  }

  const pad = 44;
  const headerH = 68;
  const vbX = Math.floor(minX - pad);
  const vbY = Math.floor(minY - pad - headerH);
  const vbW = Math.max(480, Math.ceil(maxX - minX + pad * 2));
  const vbH = Math.max(300, Math.ceil(maxY - minY + pad * 2 + headerH));

  const bg = darkTheme ? "#0d1526" : "#f7f9fc";
  const titleColor = darkTheme ? "#f8fafc" : "#132037";
  const subColor = darkTheme ? "#94a3b8" : "#5b6e8a";

  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${vbW}" height="${vbH}" viewBox="${vbX} ${vbY} ${vbW} ${vbH}">`,
    `<rect x="${vbX}" y="${vbY}" width="${vbW}" height="${vbH}" fill="${bg}"/>`,
    `<text x="${vbX + 28}" y="${vbY + 34}" font-family="Segoe UI, system-ui, sans-serif" font-size="20" font-weight="700" fill="${titleColor}">${escapeXml(title)}</text>`,
    `<text x="${vbX + 28}" y="${vbY + 54}" font-family="Segoe UI, system-ui, sans-serif" font-size="12.5" fill="${subColor}">${escapeXml(subtitle)}</text>`,
  ];

  // 1. Background frames (folder boundaries, world regions, feature swimlanes)
  for (const frame of world.querySelectorAll<HTMLElement>(
    ".folder-boundary, .world-parent-frame, .world-region, .evo-lane",
  )) {
    const r = rectOf(frame);
    const cs = getComputedStyle(frame);
    const stroke = cs.borderColor || (darkTheme ? "#334b74" : "#93a9c8");
    const fill = cs.backgroundColor || (darkTheme ? "#13203a" : "#eaf1fb");
    const dashed = cs.borderStyle === "dashed" ? ' stroke-dasharray="8 5"' : "";
    const labelEl = frame.querySelector<HTMLElement>(
      ".folder-boundary-path, .world-parent-head span, .world-region-head .label, .evo-lane-path",
    );
    const label = labelEl?.textContent?.trim() ?? "";
    out.push(
      `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="14" fill="${fill}" stroke="${stroke}" stroke-width="1.6"${dashed}/>`,
    );
    if (label) {
      out.push(
        `<text x="${r.x + 16}" y="${r.y + 24}" font-family="Cascadia Mono, Consolas, monospace" font-size="12.5" font-weight="700" fill="${darkTheme ? "#cbd5e1" : "#2f4260"}">${escapeXml(clipText(label, 48))}</text>`,
      );
    }
  }

  // 2. Column progression headers (Feature Evolution)
  for (const col of world.querySelectorAll<HTMLElement>(".evo-col-head")) {
    const r = rectOf(col);
    const label = col.textContent?.trim() ?? "";
    const isFinal = col.classList.contains("final");
    out.push(
      `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="8" fill="${isFinal ? "#1e3a8a" : "#172542"}" stroke="${isFinal ? "#60a5fa" : "#2d436e"}" stroke-width="1"/>`,
      `<text x="${r.x + r.w / 2}" y="${r.y + 20}" text-anchor="middle" font-family="Segoe UI, system-ui, sans-serif" font-size="11.5" font-weight="700" fill="${isFinal ? "#dbeafe" : "#9fb5d6"}">${escapeXml(label)}</text>`,
    );
  }

  // 3. Wires SVG layer (paths, arrowheads, edge pills)
  const wires = world.querySelector<SVGSVGElement>(".wires");
  if (wires) {
    for (const g of wires.querySelectorAll<SVGGElement>("g")) {
      const cs = getComputedStyle(g);
      const opacity = Number.parseFloat(cs.opacity);
      const opAttr = Number.isFinite(opacity) && opacity < 0.99 ? ` opacity="${opacity}"` : "";
      out.push(`<g${opAttr}>`);
      for (const child of g.children) {
        if (child.tagName === "path") {
          const cls = child.getAttribute("class") ?? "";
          if (cls.includes("hit") || cls.includes("halo") || cls.includes("fhalo")) continue;
          const d = child.getAttribute("d") ?? "";
          if (!d) continue;
          const pcs = getComputedStyle(child);
          if (cls.includes("arrow")) {
            out.push(`<path d="${d}" fill="${pcs.fill || "#6b84ad"}"/>`);
          } else {
            const dash =
              child.getAttribute("stroke-dasharray") ??
              (pcs.strokeDasharray !== "none" ? pcs.strokeDasharray : "");
            const dashAttr = dash && dash !== "none" ? ` stroke-dasharray="${dash}"` : "";
            out.push(
              `<path d="${d}" fill="none" stroke="${pcs.stroke || "#7b8fa9"}" stroke-width="${pcs.strokeWidth || "1.8"}"${dashAttr}/>`,
            );
          }
        } else if (child.tagName === "rect") {
          const pcs = getComputedStyle(child);
          const x = child.getAttribute("x") ?? "0";
          const y = child.getAttribute("y") ?? "0";
          const w = child.getAttribute("width") ?? "24";
          const h = child.getAttribute("height") ?? "20";
          const rx = child.getAttribute("rx") ?? "8";
          out.push(
            `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${pcs.fill || "#ffffff"}" stroke="${pcs.stroke || "#bcc9db"}" stroke-width="1"/>`,
          );
        } else if (child.tagName === "text") {
          const pcs = getComputedStyle(child);
          const x = child.getAttribute("x") ?? "0";
          const y = child.getAttribute("y") ?? "0";
          const txt = child.textContent?.trim() ?? "";
          if (txt) {
            out.push(
              `<text x="${x}" y="${y}" text-anchor="middle" font-family="Segoe UI, system-ui, sans-serif" font-size="11" font-weight="600" fill="${pcs.fill || "#394d6b"}">${escapeXml(txt)}</text>`,
            );
          }
        }
      }
      out.push("</g>");
    }
  }

  // 4. Cards (World/Group nodes, World files, Function cards, Logic flowchart nodes, Feature stages)
  for (const card of world.querySelectorAll<HTMLElement>(
    ".node, .world-file, .fn-card, .logic-node, .feature-stage",
  )) {
    const r = rectOf(card);
    const cs = getComputedStyle(card);
    const fill = cs.backgroundColor || (darkTheme ? "#16243d" : "#ffffff");
    const stroke = cs.borderColor || (darkTheme ? "#35507d" : "#cad4e2");
    const opacity = Number.parseFloat(cs.opacity);
    const opAttr = Number.isFinite(opacity) && opacity < 0.99 ? ` opacity="${opacity}"` : "";
    const isDecision = card.classList.contains("kind-decision");
    const isPill =
      card.classList.contains("kind-start") ||
      card.classList.contains("kind-return") ||
      card.classList.contains("kind-throw");

    out.push(`<g transform="translate(${r.x},${r.y})"${opAttr}>`);
    if (isDecision) {
      const pts = `16,0 ${r.w - 16},0 ${r.w},${r.h / 2} ${r.w - 16},${r.h} 16,${r.h} 0,${r.h / 2}`;
      out.push(`<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/>`);
    } else {
      const rx = isPill ? Math.min(28, r.h / 2) : 10;
      out.push(
        `<rect width="${r.w}" height="${r.h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`,
      );
    }

    if (card.classList.contains("logic-node")) {
      const badge = card.querySelector(".logic-badge")?.textContent?.trim() ?? "";
      const expr = card.querySelector(".logic-expr")?.textContent?.trim() ?? "";
      const detail = card.querySelector(".logic-detail")?.textContent?.trim() ?? "";
      const centered = isDecision || card.classList.contains("kind-start");
      const tx = centered ? r.w / 2 : 16;
      const anchor = centered ? ' text-anchor="middle"' : "";
      const maxCh = Math.max(18, Math.floor((r.w - 36) / 6.8));
      out.push(
        `<text x="${tx}" y="17"${anchor} font-family="Segoe UI, system-ui, sans-serif" font-size="9.5" font-weight="700" fill="#5b6e8a">${escapeXml(badge)}</text>`,
        `<text x="${tx}" y="34"${anchor} font-family="Segoe UI, system-ui, sans-serif" font-size="12" font-weight="600" fill="#152540">${escapeXml(clipText(expr, maxCh))}</text>`,
      );
      if (detail) {
        out.push(
          `<text x="${tx}" y="49"${anchor} font-family="Cascadia Mono, Consolas, monospace" font-size="10.5" fill="#647690">${escapeXml(clipText(detail, maxCh + 4))}</text>`,
        );
      }
    } else if (card.classList.contains("feature-stage")) {
      const badge = card.querySelector(".stage-role")?.textContent?.trim() ?? "";
      const name = card.querySelector(".feature-stage-name")?.textContent?.trim() ?? "";
      const story = card.querySelector(".feature-stage-story")?.textContent?.trim() ?? "";
      out.push(
        `<text x="14" y="22" font-family="Segoe UI, system-ui, sans-serif" font-size="10" font-weight="700" fill="#93c5fd">${escapeXml(badge)}</text>`,
        `<text x="14" y="44" font-family="Cascadia Mono, Consolas, monospace" font-size="13.5" font-weight="600" fill="#ffffff">${escapeXml(clipText(name, 26))}</text>`,
        `<text x="14" y="66" font-family="Segoe UI, system-ui, sans-serif" font-size="11.5" fill="#bfd0ea">${escapeXml(clipText(story, 34))}</text>`,
      );
    } else if (card.classList.contains("fn-card")) {
      const name = card.querySelector(".fn-head .label")?.textContent?.trim() ?? "";
      const sig = card.querySelector(".fn-sig")?.textContent?.trim() ?? "";
      const plain = card.querySelector(".fn-plain")?.textContent?.trim() ?? "";
      out.push(
        `<path d="M10 0 H${r.w - 10} Q${r.w} 0 ${r.w} 10 V38 H0 V10 Q0 0 10 0 Z" fill="#eef4ff"/>`,
        `<text x="14" y="24" font-family="Cascadia Mono, Consolas, monospace" font-size="13.5" font-weight="700" fill="#16336d">${escapeXml(clipText(name, 26))}</text>`,
        `<text x="14" y="56" font-family="Cascadia Mono, Consolas, monospace" font-size="11" fill="#60728f">${escapeXml(clipText(sig, 34))}</text>`,
      );
      if (plain) {
        out.push(
          `<text x="14" y="76" font-family="Segoe UI, system-ui, sans-serif" font-size="11.5" fill="#21375b">${escapeXml(clipText(plain, 36))}</text>`,
        );
      }
    } else if (card.classList.contains("world-file")) {
      const name = card.querySelector(".label")?.textContent?.trim() ?? "";
      out.push(
        `<text x="12" y="${r.h / 2 + 4}" font-family="Cascadia Mono, Consolas, monospace" font-size="11.5" fill="#24334d">${escapeXml(clipText(name, 22))}</text>`,
      );
    } else {
      // Standard architecture .node card
      const heading = card.querySelector<HTMLElement>(".heading");
      const headBg = heading ? getComputedStyle(heading).backgroundColor : "#eef2f8";
      const titleText = card.querySelector(".heading .label")?.textContent?.trim() ?? "";
      const countText = card.querySelector(".heading small")?.textContent?.trim() ?? "";
      const roleText = card.querySelector(".role-badge")?.textContent?.trim() ?? "";
      const intentText = card.querySelector(".node-intent")?.textContent?.trim() ?? "";
      out.push(
        `<path d="M10 0 H${r.w - 10} Q${r.w} 0 ${r.w} 10 V44 H0 V10 Q0 0 10 0 Z" fill="${headBg}"/>`,
        `<line x1="0" y1="44" x2="${r.w}" y2="44" stroke="#e2e8f2" stroke-width="1"/>`,
        `<text x="14" y="27" font-family="Segoe UI, system-ui, sans-serif" font-size="14" font-weight="650" fill="#1d2a42">${escapeXml(clipText(titleText, 22))}</text>`,
        `<text x="${r.w - 14}" y="27" text-anchor="end" font-family="Segoe UI, system-ui, sans-serif" font-size="12" font-weight="600" fill="#465874">${escapeXml(countText)}</text>`,
      );
      let curY = 62;
      if (roleText) {
        out.push(
          `<text x="14" y="${curY}" font-family="Segoe UI, system-ui, sans-serif" font-size="9.5" font-weight="700" fill="#2952a3">${escapeXml(roleText.toUpperCase())}</text>`,
        );
        curY += 16;
      }
      if (intentText) {
        out.push(
          `<text x="14" y="${curY}" font-family="Segoe UI, system-ui, sans-serif" font-size="11" fill="#52637e">${escapeXml(clipText(intentText, 35))}</text>`,
        );
        curY += 20;
      }
      const rows = [...card.querySelectorAll<HTMLElement>(".file .label, .symbol .label")].slice(
        0,
        4,
      );
      for (const row of rows) {
        if (curY + 14 > r.h) break;
        const txt = row.textContent?.trim() ?? "";
        if (!txt) continue;
        out.push(
          `<text x="16" y="${curY}" font-family="Cascadia Mono, Consolas, monospace" font-size="11.5" fill="#33415b">${escapeXml(clipText(txt, 28))}</text>`,
        );
        curY += 22;
      }
    }
    out.push("</g>");
  }

  out.push("</svg>");
  return out.join("\n");
}

async function svgToPngBlob(svgText: string): Promise<Blob> {
  // Use a data: URI (not blob:) so PNG rasterization obeys the strict `img-src 'self' data:` CSP.
  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
  const img = await new Promise<HTMLImageElement>((resolveImg, rejectImg) => {
    const elImg = new Image();
    elImg.onload = () => resolveImg(elImg);
    elImg.onerror = () => rejectImg(new Error("Could not rasterize SVG to PNG."));
    elImg.src = dataUrl;
  });
  const maxDim = 3600;
  const scale = Math.min(2, maxDim / Math.max(1, img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.width * scale));
  c.height = Math.max(1, Math.round(img.height * scale));
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable.");
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0);
  const png = await new Promise<Blob | null>((res) => c.toBlob(res, "image/png"));
  if (!png) throw new Error("PNG export failed.");
  return png;
}

export function exportModal(getContext: () => ExportContext | undefined) {
  const modal = document.querySelector("dialog#export-modal");
  const titleEl = get("export-view-label");
  const actionsEl = get("export-actions");
  const statusEl = get("export-status");
  const previewEl = get("export-preview");
  let copyTimer: number | undefined;

  function open() {
    if (!(modal instanceof HTMLDialogElement)) return;
    const ctx = getContext();
    if (!ctx) return;

    titleEl.textContent = ctx.viewLabel;
    statusEl.textContent = "Self-contained vector SVG, 2× PNG, or copy-ready Markdown + Mermaid.";
    previewEl.textContent = ctx.markdown;

    const dlSvg = button(
      "Download SVG",
      () => {
        const svgText = ctx.svg();
        downloadBlob(
          `${ctx.slug}.svg`,
          new Blob([svgText], { type: "image/svg+xml;charset=utf-8" }),
        );
        statusEl.textContent = `Downloaded ${ctx.slug}.svg`;
      },
      "export-btn primary",
      "save",
    );

    const dlPng = button(
      "Download PNG",
      () => {
        statusEl.textContent = "Rendering crisp 2× PNG…";
        void svgToPngBlob(ctx.svg())
          .then((blob) => {
            downloadBlob(`${ctx.slug}.png`, blob);
            statusEl.textContent = `Downloaded ${ctx.slug}.png`;
          })
          .catch((error) => {
            statusEl.textContent = error instanceof Error ? error.message : "PNG export failed.";
          });
      },
      "export-btn",
      "save",
    );

    const copyMd = button(
      "Copy Markdown",
      () => {
        void navigator.clipboard?.writeText(ctx.markdown).then(() => {
          const span = copyMd.querySelector(".label");
          if (span) span.textContent = "Copied ✓";
          statusEl.textContent = "Copied Markdown + Mermaid brief to clipboard.";
          window.clearTimeout(copyTimer);
          copyTimer = window.setTimeout(() => {
            if (span) span.textContent = "Copy Markdown";
          }, 1800);
        });
      },
      "export-btn",
      "code",
    );

    const dlMd = button(
      "Download .md",
      () => {
        downloadBlob(
          `${ctx.slug}.md`,
          new Blob([ctx.markdown], { type: "text/markdown;charset=utf-8" }),
        );
        statusEl.textContent = `Downloaded ${ctx.slug}.md`;
      },
      "export-btn",
      "save",
    );

    actionsEl.replaceChildren(dlSvg, dlPng, copyMd, dlMd);
    modal.showModal();
  }

  return { open };
}
