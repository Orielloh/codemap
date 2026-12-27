import { type Proposal, ProposalError } from "./proposal.js";

export interface DeclarationChange {
  readonly declaration: string;
  readonly from: string;
  readonly previous: string;
  readonly target: string | null;
  readonly connection: string | null;
}

// Fold redirects of redirects back to the one captured declaration they supersede.
export function transactionChanges(draft: Proposal): DeclarationChange[] {
  if (!draft.base.context) throw new ProposalError("Implementation requires an indexed base.");
  const { components, connections, removed } = draft.design;
  if (components.size)
    throw new ProposalError(
      "New components need an explicit implementation. No changes will be applied.",
    );
  const redirects = new Map<string, string>();
  for (const [id, edge] of connections) {
    let origin = edge.replace;
    while (origin?.startsWith("connection:")) {
      const change = draft.versions[Number(origin.slice("connection:".length)) - 1]?.change;
      if (change?.kind !== "connect") throw new ProposalError("Missing original connection.");
      origin = change.replace;
    }
    if (!origin || !removed.has(origin))
      throw new ProposalError(
        "New connections need explicit bindings. Redirect an indexed declaration instead.",
      );
    redirects.set(origin, id);
  }
  if (!removed.size)
    throw new ProposalError("Redirect or disconnect an indexed declaration first.");
  return [...removed].map((declaration) => {
    const before = draft.base.links.get(declaration);
    if (!before) throw new ProposalError("Missing original declaration.");
    const connection = redirects.get(declaration) ?? null;
    const target = connection ? (connections.get(connection)?.to ?? null) : null;
    if (target === before.to)
      throw new ProposalError("The redirect leaves the dependency unchanged.");
    return { declaration, from: before.from, previous: before.to, target, connection };
  });
}
