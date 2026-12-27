# Architectural proposal sandbox

Open **Design** on the [local canvas](canvas.md). Choose the live index or **Blank architecture**. Record an objective and an acceptance check. Keep the acceptance check specific enough to test after an eventual implementation. A blank design can start without a working TypeScript index.

## Design a connection

1. Under **Components**, bring an indexed module into view or enter a proposed path such as `services/ingest.ts`. Selecting a module changes only the view. Adding a component records a design operation.
2. Select the component heading. Declare an **Output** named `Publish document` with channel `request` and contract `Document@1`.
3. Add `storage/archive.ts` and declare an **Input** named `Store document`. Try `TaskPlan@1` to inspect a mismatch. Undo that declaration and use `Document@1` instead.
4. Select the output and input, drag from the output to the input, or use the two selectors under **Connect**. The square socket is an output. The circle is an input. Review the validation result before **Confirm connection**. **Cancel connection** drops the pending selection.
5. Compare **Show base** and **Show proposed**. Solid arrows represent indexed declarations. Blue dashed arrows represent proposed connections. Red dotted arrows represent proposed declaration removals. The editor shows the operation, its direction and the affected modules.

For an existing dependency, select the importing module and choose an outgoing declaration by target and offset. Inspect the captured source. **Propose disconnect** removes that declaration from the proposed design. To replace it, first declare an output on the original source component and an input on the new target. Select **Redirect**, choose both ports and confirm. The replacement is one operation. Undo restores the original declaration and removes the new connection together. A bundle can contain several declarations. Select the individual declaration before changing it.

## Design rules

- A directed connection declares a dependency from the producer to the receiving component. Choose one of `request`, `event` or `stream`. Names are unique within a component. Contract identifiers use a case-sensitive name and positive version, for example `catalog.Document@2`. An input accepts a single producer. An output can feed several inputs.
- The checker requires different components, output-to-input direction, matching channel and exact contract. Equal names and versions establish compatibility only under these declarations. Existing imports do not automatically become ports. Verify actual schemas, return types, scheduling, side effects, authorization, ownership and failure handling separately.
- Indexed drafts use [project boundary rules](diagnostics.md), including rules whose endpoints first appear in the proposal. Required matches block the change. Advisory matches and potential cycles surface for review. Cycle detection follows all resolved indexed dependencies and draft links, excluding proposed removals. A type-only import can complete a static cycle. Unresolved dependencies and dynamic dispatch remain gaps.
- Workflows in the inspector describe the indexed modules touched by an operation. Check the [underlying traces](functionality.md) before concluding a workflow will change. A blank draft has no indexed dependencies, project policies or workflow evidence.

## History and custody

**History** compares the selected version with its base and lists every operation with its parent. Select an older version to inspect it. Editing from that version creates an alternative while retaining the other branch. Undo follows parents. Redo follows the path just undone. Selecting another version or making a change resets redo. Use Ctrl or Command with Z, and add Shift for redo. Text fields keep native undo.

**Close** or Escape suspends the draft in this tab. **Discard** asks for confirmation. **Export JSON** saves every version and the selected head. Reloading the tab clears the in-memory session. Use **Open proposal JSON** on the start screen to restore an export. Keep exports private. They can contain module paths, objectives, contract names and canonical IDs.

The [AIR implementation](../packages/air/src/proposal.ts) exports schema version 1, scope `architectural-proposal`. A blank base is null. An indexed base records repository, analyzer and revision. Version 0 is the original base. A component's creation version determines its draft identity. A port is identified by its creation version. A connection can reference one exact dependency or draft link to replace. All branches replay through the same checks on import. The document carries no executable instructions, source code snapshot or approval authority.

A failed refresh or revision change locks an indexed draft. Review it or export it. To reopen, restore the original analyzed inputs and configuration. Automatic rebasing could attach a change to the wrong declaration. The browser has no source mutation or approval endpoint. Use [controlled implementation](transactions.md) to authorize a reviewed export in the local CLI and inspect the isolated result.

The board shows up to 24 components at once. Search to bring earlier components back. The first 30 search matches are shown. The complete design participates in validation. Drafts are limited to 200 operations across branches and imports to 4 MiB. The [project benchmark](../benchmarks/project.ts) checks a connection across a 2,000-module cycle against a provisional 100 ms in-memory preview budget. It excludes browser layout, project loading and file import.

See [ADR 0006](decisions/0006-proposal-sandbox.md) and the [proposal fixtures](../tests/proposal.test.ts).
