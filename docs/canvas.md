# Living architectural canvas

Run `pnpm canvas` in the workspace and open the printed URL. Supply a repository label and relative configuration to narrow the index, for example `pnpm canvas codemap apps/cli/tsconfig.json`. For another trusted checkout, build CodeMap once with `pnpm build`, change to the checkout root and run `node /absolute/path/to/CodeMap/apps/cli/dist/canvas.js my-project`. The default configuration is `tsconfig.json`. Set `CODEMAP_PORT` to change port 4173.

Choose **Trace** for [synchronized functionality, call sites and source](functionality.md). Choose **Health** for [diagnostics and contribution analysis](diagnostics.md). Choose **Design** for [typed connections and versioned proposals](proposals.md). The instructions below describe the normal dependency view.

## Read the map

- An overview node represents the directory of an owning TypeScript configuration. Files owned by the root configuration use their first directory or the repository root. Names and icons are navigation cues. A folder alone carries no conclusion about service boundaries, architectural health or execution.
- Choose a group heading to enter its modules. Choose a module or symbol to open the inspector. Search with Ctrl+K or Cmd+K. Enter opens the first match. Escape closes the inspector or returns to the overview.
- The circle marks the importing or re-exporting side. The arrow points to the immediate dependency. A count gives the number of declarations in that direction under the current filter. Dashed paths contain exclusively re-exports. Type bindings include mixed declarations with an explicit type-only binding.
- Select a connection to see its individual declarations. Follow a resolved binding to its canonical definition or choose **View declaration** for the importing statement. Source locations use one-based lines and columns. Identifier use offsets are zero-based UTF-16 positions in the captured module.
- Use **List** for unresolved, same-node or off-page relationships. Inside a group the list includes every matching outgoing declaration, even those targeting another group. Footer counts describe the whole project.
- Pan by dragging the background or using arrow keys on the map. Zoom with the wheel or + and −. F fits the view. Drag a heading or use Shift and an arrow key to pin a position. Filters preserve positions. Pins are local to the tab, clear on reload or a switch to the narrow layout, and never affect the index.

## Freshness and limits

Visible tabs check the local server every ten seconds. It compares candidate paths, sizes and change times before recapturing the [project](project-index.md). Use **Reindex project** to force a read. A successful change replaces the index, closes old evidence and keeps surviving pins. A failure marks the previous view stale. Cancel stops the browser request. A synchronous server pass can still finish. The next poll can recover.

Only run this on a trusted local machine. The server binds to IPv4 loopback and requires same-origin browser requests for project data. Other local processes can read indexed source while it runs. Do not forward this port. Stop with Ctrl+C. Files are captured individually, so avoid concurrent bulk rewrites.

The browser receives the full v2 index on a revision change. Source loads on demand by module ID and revision. The map shows 24 nodes per page and up to five rows per node. The list shows 60 declarations per page. Dense graphs and manual overlaps can still obscure paths. Use search or the list to bypass layout. Larger deployments need browser performance measurements and bounded server queries before increasing the [index limits](project-index.md).
