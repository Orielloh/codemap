import { strict as assert } from "node:assert";
import { test } from "node:test";
import { testLeads } from "../src/test-leads.ts";

const reference = (target: string) => ({ target, range: { start: 1, end: 4 } });

test("prioritize references to the selected function over shared collaborators", () => {
  const leads = testLeads(
    [
      { path: "price.test.ts", references: [reference("price")] },
      {
        path: "checkout.spec.ts",
        references: [reference("price"), reference("checkout"), reference("checkout")],
      },
      { path: "checkout.ts", references: [reference("checkout")] },
    ],
    "checkout",
    new Set(["price"]),
  );
  assert.deepEqual(leads.direct, ["checkout.spec.ts"]);
  assert.deepEqual(leads.related, ["price.test.ts"]);
});

test("keep indirect suites selectable without inferring involvement from names", () => {
  const leads = testLeads(
    [
      { path: "checkout.test.ts", references: [reference("unrelated")] },
      { path: "adapter.spec.ts", references: [] },
    ],
    "checkout",
    new Set(),
  );
  assert.deepEqual(leads.other, ["checkout.test.ts", "adapter.spec.ts"]);
  assert.equal(leads.direct.length, 0);
});
