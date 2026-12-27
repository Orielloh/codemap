import { strict as assert } from "node:assert";
import { test } from "node:test";
import { moduleId, type Port, Proposal, proposalBase } from "@codemap/air";
import { TypeScriptProject } from "@codemap/typescript-analysis";

function fixture() {
  const analysis = new TypeScriptProject("fixture").analyze(
    new Map([
      ["tsconfig.json", "{}"],
      [
        "codemap.json",
        JSON.stringify({
          version: 1,
          boundaries: [
            { from: "core", to: "ui", reason: "Keep core independent.", level: "required" },
            { from: "core", to: "api", reason: "Prefer the gateway.", level: "advisory" },
          ],
        }),
      ],
      ["core/start.ts", "import '../legacy.js'; import '../legacy.js';"],
      ["legacy.ts", "export const value=1;"],
      ["api/input.ts", "import '../hidden.js';"],
      ["hidden.ts", "import './core/start.js';"],
      ["ui/view.ts", "export const render=1;"],
    ]),
  );
  return proposalBase(analysis.index, analysis.diagnostics());
}
const port = (
  component: string,
  direction: Port["direction"],
  name = direction.toString(),
): Port => ({
  kind: "port",
  component,
  direction,
  name,
  channel: "request",
  contract: "Document@1",
});
const connect = { kind: "connect", output: 3, input: 4, replace: null } as const;
function blank() {
  const draft = new Proposal(proposalBase(), "Route documents", "Check every upload.");
  draft.record({ kind: "component", path: "upload" });
  draft.record({ kind: "component", path: "archive" });
  draft.record(port("component:1", "output"));
  draft.record(port("component:2", "input"));
  return draft;
}

test("invalid proposals leave the timeline unchanged and single-producer inputs fail closed", () => {
  const draft = blank();
  const before = draft.document();
  assert.throws(() => draft.record({ kind: "component", path: "../unsafe" }), /relative/);
  assert.throws(() => draft.record({ kind: "component", path: "UPLOAD" }), /already exists/);
  assert.throws(() => draft.record(port("missing", "input")), /Unknown/);
  assert.throws(() => draft.record({ ...connect, output: 4, input: 3 }), /output/);
  assert.throws(
    () => draft.record({ ...port("component:1", "input"), contract: "Document" }),
    /version/,
  );
  assert.deepEqual(draft.document(), before);
  draft.record(port("component:1", "input"));
  draft.record({ ...port("component:2", "input", "events"), channel: "event" });
  draft.record({ ...port("component:2", "input", "new"), contract: "Document@2" });
  assert.throws(() => draft.record({ ...connect, input: 5 }), /another component/);
  assert.throws(() => draft.record({ ...connect, input: 6 }), /channel/);
  assert.throws(() => draft.preview({ ...connect, input: 7 }), /Document@2/);
  assert.equal(draft.head, 7);
  draft.record(connect);
  assert.throws(() => draft.record(connect), /producer/);
  draft.record({ kind: "disconnect", link: "connection:8" });
  assert.equal(draft.design.connections.size, 0);
  draft.undo();
  assert.equal(draft.design.connections.size, 1);
});

test("undo plus a new operation retains both branches and replay checks every version", () => {
  const draft = blank();
  draft.record(connect);
  draft.undo();
  assert.equal(draft.design.connections.size, 0);
  draft.redo();
  assert.equal(draft.design.connections.size, 1);
  draft.undo();
  draft.record({ kind: "component", path: "alternative" });
  assert.equal(draft.canRedo, false);
  assert.equal(draft.at(5).connections.size, 1);
  assert.equal(draft.at(6).connections.size, 0);
  assert.equal(draft.versions[5]?.parent, 4);
  const document = draft.document();
  const restored = Proposal.restore(proposalBase(), JSON.parse(JSON.stringify(document)));
  assert.deepEqual(restored.document(), document);
  restored.select(5);
  assert.equal(restored.design.connections.size, 1);
  for (const patch of [
    { schemaVersion: 2 },
    { approved: true },
    { head: 9 },
    { scope: "approved" },
    { base: {} },
    { versions: [{ id: 1, parent: 1, change: connect }] },
  ]) {
    assert.throws(() => Proposal.restore(proposalBase(), { ...document, ...patch }));
  }
  document.versions[4] = { id: 5, parent: 4, change: { ...connect, input: 99 } };
  assert.throws(() => Proposal.restore(proposalBase(), document), /output/);
});

test("redirect checks hidden paths and policy, preserves parallel declarations and rejects a stale base", () => {
  const base = fixture();
  const draft = new Proposal(base, "Route calls", "Run contract tests.");
  const core = moduleId("fixture", "core/start.ts");
  const links = base.outgoing.get(core);
  const replace = links?.[0];
  assert.ok(replace && links.length === 2);
  draft.record(port(core, "output"));
  draft.record(port(moduleId("fixture", "ui/view.ts"), "input"));
  draft.record(port(moduleId("fixture", "api/input.ts"), "input"));
  assert.throws(() => draft.record({ ...connect, output: 1, input: 2, replace }), /Prohibited/);
  assert.equal(draft.design.removed.size, 0);
  const redirect = { ...connect, output: 1, input: 3, replace };
  const warnings = draft.preview(redirect);
  assert.match(warnings.join(" "), /gateway.+cycle/);
  assert.equal(draft.head, 3);
  draft.record(redirect);
  assert.deepEqual(draft.design.removed, new Set([replace]));
  assert.equal(draft.design.connections.size, 1);
  assert.equal(base.outgoing.get(core)?.length, 2);
  assert.throws(() => draft.record({ kind: "disconnect", link: replace }), /live/);
  assert.deepEqual(Proposal.restore(base, draft.document()).design, draft.design);
  assert.throws(
    () =>
      Proposal.restore(base, { ...draft.document(), base: { ...base.context, revision: "other" } }),
    /revision/,
  );
  draft.undo();
  assert.equal(draft.design.removed.size, 0);
  assert.equal(draft.design.connections.size, 0);
});

test("policy also protects newly proposed paths and a rejected redirect preserves an existing producer", () => {
  const draft = new Proposal(fixture(), "Protect the domain", "Check directions.");
  draft.record({ kind: "component", path: "core/new.ts" });
  draft.record({ kind: "component", path: "integrations/gateway.ts" });
  draft.record(port("component:1", "output"));
  draft.record(port("component:2", "input"));
  draft.record(connect);
  draft.record({ kind: "component", path: "ui/new.ts" });
  draft.record(port("component:6", "input"));
  const before = draft.document();
  assert.throws(
    () => draft.record({ ...connect, replace: "connection:5", input: 7 }),
    /Prohibited/,
  );
  assert.deepEqual(draft.document(), before);
  assert.equal(draft.design.connections.get("connection:5")?.input, 4);
});

test("source policy is mandatory for indexed design, and history size is bounded across branches", () => {
  const index = new TypeScriptProject("fixture").index(
    new Map([
      ["tsconfig.json", "{}"],
      ["entry.ts", "export const value = 1;"],
    ]),
  );
  assert.throws(() => proposalBase(index), /same revision/);
  const draft = blank();
  while (draft.versions.length < 200) {
    draft.select(0);
    draft.record({ kind: "component", path: "alternative" });
  }
  assert.throws(() => draft.record({ kind: "component", path: "extra" }), /limit/);
  assert.equal(draft.head, 200);
});
