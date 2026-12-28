import type { ArchitectureDiff } from "./diff.js";
import type { FeatureEvolution, PlatformFeature } from "./feature-map.js";
import { directoryOf, type FolderAnalysis } from "./folders.js";
import { explainLogicNode } from "./guide.js";
import { type ArchitectureIntent, groupKeyOf } from "./intent.js";
import type { LogicDiagram } from "./logic.js";
import type { ProjectIndex } from "./project.js";

function basename(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function mermaidId(raw: string): string {
  const safe = raw.replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+/, "");
  return `n_${safe || "root"}`;
}

function mermaidLabel(raw: string): string {
  return raw
    .replace(/"/g, "'")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Generates a shareable, copy-ready Markdown Architecture Report (or GitHub PR Diff Brief
 * when `diff` is provided) with an embedded Mermaid supply-flow diagram.
 */
export function exportArchitectureMarkdown(
  index: ProjectIndex,
  intent: ArchitectureIntent,
  folders: FolderAnalysis,
  features: readonly PlatformFeature[],
  diff?: ArchitectureDiff,
): string {
  const lines: string[] = [];
  const totalSymbols = index.modules.reduce((acc, m) => acc + m.symbols.length, 0);
  const totalLinks = index.modules.reduce((acc, m) => acc + m.dependencies.length, 0);
  const stacks = intent.frameworks.map((f) => f.label);

  lines.push(
    diff
      ? `# Architecture Change Brief — ${index.repository}`
      : `# Architecture Overview — ${index.repository}`,
    "",
    `- **Scope**: ${index.modules.length} files · ${totalSymbols} symbols · ${totalLinks} links`,
    ...(stacks.length ? [`- **Detected stack**: ${stacks.join(", ")}`] : []),
    `- **Revision**: \`${index.revision}\``,
  );

  if (diff) {
    lines.push(
      `- **Comparison**: \`${diff.baseLabel}\` → \`${diff.currentLabel}\``,
      "",
      "## Change Summary",
      diff.summary,
      "",
      "| Metric | Count |",
      "| --- | ---: |",
      `| Modules added | +${diff.counts.modulesAdded} |`,
      `| Modules modified | ~${diff.counts.modulesModified} |`,
      `| Modules removed | -${diff.counts.modulesRemoved} |`,
      `| New supply links | +${diff.counts.edgesAdded} |`,
      `| Removed supply links | -${diff.counts.edgesRemoved} |`,
      `| New cross-folder crossings | ${diff.counts.newCrossFolderEdges} |`,
      `| New cross-package crossings | ${diff.counts.newCrossGroupEdges} |`,
      ...(diff.counts.newBoundaryViolations > 0
        ? [`| New boundary violations | **${diff.counts.newBoundaryViolations}** |`]
        : []),
    );

    if (diff.newBoundaryViolations.length) {
      lines.push("", "### New Boundary Violations");
      for (const v of diff.newBoundaryViolations.slice(0, 20)) {
        const badge = v.rule.level === "required" ? "REQUIRED" : "ADVISORY";
        lines.push(
          `- **[${badge}]** \`${v.fromPath}\` → \`${v.toPath}\` (rule: \`${v.rule.from}\` ↛ \`${v.rule.to}\` — ${v.rule.reason})`,
        );
      }
    }

    const changedMods = diff.modules;
    if (changedMods.length) {
      lines.push("", "### Changed Files");
      for (const m of changedMods.slice(0, 25)) {
        const tag =
          m.status === "added" ? "Added" : m.status === "removed" ? "Removed" : "Modified";
        lines.push(`- **${tag}** \`${m.path}\` (${m.summary})`);
      }
      if (changedMods.length > 25) {
        lines.push(`- *…and ${changedMods.length - 25} more files*`);
      }
    }

    const crossEdges = diff.edges.filter((e) => e.status === "added" && e.crossFolder);
    if (crossEdges.length) {
      lines.push("", "### New Cross-Folder Connections");
      for (const e of crossEdges.slice(0, 15)) {
        lines.push(
          `- \`${e.fromPath}\` → \`${e.toPath}\` (${directoryOf(e.fromPath)}/ → ${directoryOf(e.toPath)}/)`,
        );
      }
    }

    if (diff.impactedFeatures.length) {
      lines.push("", "### Impacted Platform Features");
      for (const f of diff.impactedFeatures) {
        lines.push(`- **${f.title}** (\`${f.filePath}\`) — ${f.summary}`);
      }
    }
  }

  // Supply-flow Mermaid diagram between architectural groups
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const groupKeys = Object.keys(intent.groups).sort();
  const groupEdges = new Map<string, { from: string; to: string; count: number }>();

  for (const mod of index.modules) {
    const consumerGroup = groupKeyOf(mod);
    for (const dep of mod.dependencies) {
      if (!dep.target) continue;
      const target = byId.get(dep.target);
      if (!target) continue;
      const providerGroup = groupKeyOf(target);
      if (providerGroup === consumerGroup) continue;
      // Supply-flow direction: Provider -> Consumer
      const key = `${providerGroup}\0${consumerGroup}`;
      const existing = groupEdges.get(key) ?? { from: providerGroup, to: consumerGroup, count: 0 };
      existing.count++;
      groupEdges.set(key, existing);
    }
  }

  lines.push(
    "",
    "## Architecture Map (Supply Flow: Provider → Consumer)",
    "",
    "```mermaid",
    "flowchart LR",
  );

  // Cluster groups by top-level parent directory (packages/, apps/, etc.)
  const byParent = new Map<string, string[]>();
  for (const key of groupKeys) {
    const parent = key.includes("/") ? (key.split("/")[0] ?? ".") : ".";
    const list = byParent.get(parent) ?? [];
    list.push(key);
    byParent.set(parent, list);
  }

  for (const [parent, keys] of [...byParent.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (parent !== "." && keys.length > 1) {
      lines.push(`  subgraph ${mermaidId(`dir_${parent}`)}["${mermaidLabel(`${parent}/`)}"]`);
      for (const k of keys) {
        const g = intent.groups[k];
        const lbl = `${g?.name ?? k} (${g?.roleLabel ?? "Module"})`;
        lines.push(`    ${mermaidId(k)}["${mermaidLabel(lbl)}"]`);
      }
      lines.push("  end");
    } else {
      for (const k of keys) {
        const g = intent.groups[k];
        const lbl = `${g?.name ?? k} (${g?.roleLabel ?? "Module"})`;
        lines.push(`  ${mermaidId(k)}["${mermaidLabel(lbl)}"]`);
      }
    }
  }

  for (const edge of [...groupEdges.values()].sort(
    (a, b) => b.count - a.count || a.from.localeCompare(b.from),
  )) {
    lines.push(
      `  ${mermaidId(edge.from)} -->|"${edge.count} ${edge.count === 1 ? "link" : "links"}"| ${mermaidId(edge.to)}`,
    );
  }
  lines.push("```");

  if (groupKeys.length) {
    lines.push(
      "",
      "## Architectural Areas",
      "",
      "| Area | Role | Main Module | Summary |",
      "| --- | --- | --- | --- |",
    );
    for (const k of groupKeys) {
      const g = intent.groups[k];
      if (!g) continue;
      const mainFile = g.mainModulePath ? `\`${g.mainModulePath}\`` : "—";
      lines.push(`| \`${k}\` | ${g.roleLabel} | ${mainFile} | ${g.summary} |`);
    }
  }

  if (folders.folderOrder.length) {
    lines.push(
      "",
      "## Folder Boundaries & Cohesion",
      "",
      "| Folder | Files | Cohesion | Misplaced |",
      "| --- | ---: | --- | ---: |",
    );
    for (const fp of folders.folderOrder.slice(0, 20)) {
      const f = folders.folders[fp];
      if (!f) continue;
      lines.push(
        `| \`${fp}/\` | ${f.modules.length} | ${f.cohesionLabel} | ${f.misplaced.length} |`,
      );
    }
  }

  if (features.length && !diff) {
    lines.push("", "## Discovered Platform Features");
    for (const feat of features.slice(0, 12)) {
      lines.push(`- **${feat.title}** (\`${feat.filePath}\`) — ${feat.summary}`);
    }
  }

  lines.push("", "*Generated deterministically by CodeMap.*");
  return lines.join("\n");
}

/**
 * Generates a shareable Markdown + Mermaid Feature Evolution document showing
 * left-to-right cumulative build-up across physical folders into the Final Feature.
 */
export function exportFeatureMarkdown(evo: FeatureEvolution): string {
  const lines: string[] = [
    `# Feature Map — ${evo.title}`,
    "",
    `- **Destination file**: \`${evo.rootPath}\``,
    `- **Summary**: ${evo.summary}`,
    `- **Revision**: \`${evo.revision}\``,
    "",
    "## Left-to-Right Evolution (Foundations → Final Feature)",
    "",
    "```mermaid",
    "flowchart LR",
  ];

  for (const folder of evo.folders) {
    const mods = evo.modules.filter((m) => m.folder === folder.path);
    if (!mods.length) continue;
    const title = folder.isFinalFolder ? `${folder.path}/ (Destination)` : `${folder.path}/`;
    lines.push(`  subgraph ${mermaidId(`folder_${folder.path}`)}["${mermaidLabel(title)}"]`);
    for (const m of mods) {
      const tag = m.stage === "final" ? " ★" : "";
      lines.push(`    ${mermaidId(m.moduleId)}["${mermaidLabel(`${basename(m.path)}${tag}`)}"]`);
    }
    lines.push("  end");
  }

  for (const edge of evo.edges) {
    const lbl = edge.count > 1 ? `|"${edge.count}×"|` : "";
    lines.push(`  ${mermaidId(edge.from)} -->${lbl} ${mermaidId(edge.to)}`);
  }
  lines.push(
    "```",
    "",
    "## Evolution Stages",
    "",
    "| # | Stage | File | Role | Narrative |",
    "| ---: | --- | --- | --- | --- |",
  );

  for (const m of evo.modules) {
    const stage =
      m.stage === "final" ? "Final Feature" : m.stage === "foundation" ? "Foundation" : "Evolves";
    lines.push(`| ${m.order} | ${stage} | \`${m.path}\` | ${m.roleLabel} | ${m.narrative} |`);
  }

  lines.push("", "*Generated deterministically by CodeMap.*");
  return lines.join("\n");
}

/**
 * Generates a shareable Markdown + Mermaid Flowchart for a Level 4 Function Logic Diagram,
 * honoring Plain English mode when enabled.
 */
export function exportLogicMarkdown(
  title: string,
  filePath: string,
  diagram: LogicDiagram,
  plainEnglish = false,
): string {
  const edgePlain: Record<string, string> = {
    Yes: "If true",
    No: "Otherwise",
    Catch: "On error",
    Loop: "Repeat",
    Done: "Finished",
  };
  const lines: string[] = [
    `# Logic Flowchart — ${title}()`,
    "",
    `- **File**: \`${filePath}\``,
    `- **Mode**: ${plainEnglish ? "Plain English" : "Code Expressions"}`,
    "",
    "```mermaid",
    "flowchart TD",
  ];

  for (const node of diagram.nodes) {
    const text = plainEnglish ? explainLogicNode(node, diagram.params).headline : node.label;
    const lbl = mermaidLabel(truncate(text, 72));
    const id = mermaidId(node.id);
    if (node.kind === "start" || node.kind === "return" || node.kind === "throw") {
      lines.push(`  ${id}(["${lbl}"])`);
    } else if (node.kind === "decision") {
      lines.push(`  ${id}{"${lbl}"}`);
    } else if (node.kind === "call") {
      lines.push(`  ${id}[["${lbl}"]]`);
    } else {
      lines.push(`  ${id}["${lbl}"]`);
    }
  }

  for (const edge of diagram.edges) {
    const rawLbl = edge.label;
    const lbl = rawLbl ? (plainEnglish ? (edgePlain[rawLbl] ?? rawLbl) : rawLbl) : undefined;
    const arrow = edge.kind === "catch" || edge.kind === "loop" ? "-.->" : "-->";
    lines.push(
      lbl
        ? `  ${mermaidId(edge.from)} ${arrow}|"${mermaidLabel(lbl)}"| ${mermaidId(edge.to)}`
        : `  ${mermaidId(edge.from)} ${arrow} ${mermaidId(edge.to)}`,
    );
  }

  lines.push("```", "", "*Generated deterministically by CodeMap.*");
  return lines.join("\n");
}

/**
 * Renders a crisp, self-contained vector SVG of the repository's World Architecture Map
 * (supply flow left-to-right across areas, grouped cleanly with zero external dependencies).
 * Works identically in headless CLI/CI and in the browser.
 */
export function renderArchitectureSvg(
  index: ProjectIndex,
  intent: ArchitectureIntent,
  folders: FolderAnalysis,
): string {
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const groupKeys = Object.keys(intent.groups).sort();

  // Compute topological columns (provider on left, consumer on right).
  const provides = new Map<string, Set<string>>();
  const depends = new Map<string, Set<string>>();
  const edgeCounts = new Map<string, { from: string; to: string; count: number }>();

  for (const k of groupKeys) {
    provides.set(k, new Set());
    depends.set(k, new Set());
  }

  for (const mod of index.modules) {
    const consumer = groupKeyOf(mod);
    for (const dep of mod.dependencies) {
      if (!dep.target) continue;
      const target = byId.get(dep.target);
      if (!target) continue;
      const provider = groupKeyOf(target);
      if (provider === consumer) continue;
      provides.get(provider)?.add(consumer);
      depends.get(consumer)?.add(provider);
      const pair = `${provider}\0${consumer}`;
      const cur = edgeCounts.get(pair) ?? { from: provider, to: consumer, count: 0 };
      cur.count++;
      edgeCounts.set(pair, cur);
    }
  }

  const colOf = new Map<string, number>();
  for (let rank = 0; rank < 6; rank++) {
    const ready = groupKeys.filter(
      (k) => !colOf.has(k) && [...(depends.get(k) ?? [])].every((p) => colOf.has(p)),
    );
    if (!ready.length) break;
    for (const k of ready) colOf.set(k, rank);
  }
  const maxAssigned = Math.max(0, ...colOf.values());
  for (const k of groupKeys) {
    if (!colOf.has(k)) colOf.set(k, maxAssigned + 1);
  }

  const columns = new Map<number, string[]>();
  for (const k of groupKeys) {
    const c = colOf.get(k) ?? 0;
    const list = columns.get(c) ?? [];
    list.push(k);
    columns.set(c, list);
  }

  const cardW = 248;
  const cardH = 112;
  const colGap = 110;
  const rowGap = 28;
  const padX = 48;
  const padTop = 92;
  const padBottom = 48;

  const sortedCols = [...columns.keys()].sort((a, b) => a - b);
  const maxRows = Math.max(1, ...sortedCols.map((c) => columns.get(c)?.length ?? 0));
  const totalW =
    padX * 2 + Math.max(1, sortedCols.length) * cardW + Math.max(0, sortedCols.length - 1) * colGap;
  const totalH = padTop + padBottom + maxRows * cardH + Math.max(0, maxRows - 1) * rowGap;

  const boxes = new Map<string, { x: number; y: number; w: number; h: number }>();
  sortedCols.forEach((col, ci) => {
    const keys = columns.get(col) ?? [];
    const colH = keys.length * cardH + Math.max(0, keys.length - 1) * rowGap;
    const startY = padTop + (totalH - padTop - padBottom - colH) / 2;
    keys.forEach((k, ri) => {
      boxes.set(k, {
        x: padX + ci * (cardW + colGap),
        y: startY + ri * (cardH + rowGap),
        w: cardW,
        h: cardH,
      });
    });
  });

  const palette: Record<string, { accent: string; tint: string }> = {
    foundation: { accent: "#2b62e6", tint: "#ecf2ff" },
    engine: { accent: "#14779b", tint: "#e6f6fc" },
    app: { accent: "#078878", tint: "#e9f9f5" },
    tests: { accent: "#a7499d", tint: "#fceffa" },
    benchmarks: { accent: "#cc5e22", tint: "#fff2e7" },
    package: { accent: "#506485", tint: "#eef2f8" },
  };

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(totalW)}" height="${Math.round(totalH)}" viewBox="0 0 ${Math.round(totalW)} ${Math.round(totalH)}">`,
    `<defs><marker id="cm-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#6b84ad"/></marker></defs>`,
    `<rect width="100%" height="100%" fill="#f7f9fc"/>`,
    `<text x="${padX}" y="40" font-family="Segoe UI, system-ui, sans-serif" font-size="22" font-weight="700" fill="#132037">${escapeXml(index.repository)} — Architecture Map</text>`,
    `<text x="${padX}" y="62" font-family="Segoe UI, system-ui, sans-serif" font-size="13" fill="#5b6e8a">${escapeXml(`${index.modules.length} files · ${folders.folderOrder.length} folders · Supply flow: Provider → Consumer`)}</text>`,
  ];

  // Draw supply-flow curves
  for (const edge of edgeCounts.values()) {
    const from = boxes.get(edge.from);
    const to = boxes.get(edge.to);
    if (!from || !to) continue;
    const goingRight = to.x >= from.x;
    const sx = goingRight ? from.x + from.w : from.x;
    const sy = from.y + from.h / 2;
    const ex = goingRight ? to.x : to.x + to.w;
    const ey = to.y + to.h / 2;
    const dir = goingRight ? 1 : -1;
    const bend = Math.max(44, Math.abs(ex - sx) * 0.44);
    const d = `M${sx} ${sy} C${sx + dir * bend} ${sy}, ${ex - dir * bend} ${ey}, ${ex - dir * 6} ${ey}`;
    const mx = (sx + ex) / 2;
    const my = (sy + ey) / 2;
    parts.push(
      `<path d="${d}" fill="none" stroke="#6b84ad" stroke-width="1.8" marker-end="url(#cm-arrow)"/>`,
      `<rect x="${mx - 13}" y="${my - 10}" width="26" height="20" rx="7" fill="#ffffff" stroke="#bcc9db" stroke-width="1"/>`,
      `<text x="${mx}" y="${my + 4}" text-anchor="middle" font-family="Segoe UI, system-ui, sans-serif" font-size="11" font-weight="600" fill="#425675">${edge.count}</text>`,
    );
  }

  // Draw area cards
  for (const k of groupKeys) {
    const box = boxes.get(k);
    const g = intent.groups[k];
    if (!box || !g) continue;
    const tone = palette[g.kind] ?? { accent: "#506485", tint: "#eef2f8" };
    const fileCount = index.modules.filter((m) => groupKeyOf(m) === k).length;
    const mainLabel = g.mainModulePath
      ? `Main: ${basename(g.mainModulePath)}`
      : `${directoryOf(k)}`;
    parts.push(
      `<g transform="translate(${box.x},${box.y})">`,
      `<rect width="${box.w}" height="${box.h}" rx="11" fill="#ffffff" stroke="#cad4e2" stroke-width="1.2"/>`,
      `<path d="M11 0 H${box.w - 11} Q${box.w} 0 ${box.w} 11 V38 H0 V11 Q0 0 11 0 Z" fill="${tone.tint}"/>`,
      `<line x1="0" y1="38" x2="${box.w}" y2="38" stroke="#e2e8f2" stroke-width="1"/>`,
      `<text x="14" y="24" font-family="Segoe UI, system-ui, sans-serif" font-size="14" font-weight="700" fill="#1d2a42">${escapeXml(truncate(g.name, 22))}</text>`,
      `<text x="${box.w - 14}" y="24" text-anchor="end" font-family="Segoe UI, system-ui, sans-serif" font-size="12" font-weight="600" fill="${tone.accent}">${fileCount}</text>`,
      `<text x="14" y="57" font-family="Segoe UI, system-ui, sans-serif" font-size="10" font-weight="700" fill="${tone.accent}">${escapeXml(g.roleLabel.toUpperCase())}</text>`,
      `<text x="14" y="76" font-family="Segoe UI, system-ui, sans-serif" font-size="11.5" fill="#4a5d79">${escapeXml(truncate(g.summary, 36))}</text>`,
      `<text x="14" y="96" font-family="Cascadia Mono, Consolas, monospace" font-size="11" fill="#687a96">${escapeXml(truncate(mainLabel, 34))}</text>`,
      `</g>`,
    );
  }

  parts.push("</svg>");
  return parts.join("\n");
}
