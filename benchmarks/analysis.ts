import { strict as assert } from "node:assert";
import { analyzeTypeScript } from "@codemap/typescript-analysis";

const moduleCount = 200;
const importsPerModule = 5;
const budgetMs = 500;
const files = new Map<string, string>();
for (let i = 0; i < moduleCount; i++) {
  const imports = Array.from(
    { length: importsPerModule },
    (_, j) => `import './module-${(i + j + 1) % moduleCount}.js';`,
  );
  files.set(`module-${i}.ts`, imports.join("\n"));
}

function measure(): number {
  const start = performance.now();
  const snapshot = analyzeTypeScript("benchmark", files);
  const elapsed = performance.now() - start;
  assert.equal(snapshot.modules.length, moduleCount);
  assert.equal(snapshot.relationships.length, moduleCount * importsPerModule);
  assert.ok(snapshot.relationships.every((r) => r.resolution.status === "resolved"));
  return elapsed;
}

const first = measure();
const times = Array.from({ length: 20 }, measure).sort((a, b) => a - b);
const p95 = times[18];
assert.ok(p95 !== undefined);
console.log(
  `${moduleCount} modules, ${moduleCount * importsPerModule} declarations. First ${first.toFixed(1)} ms, warm p95 ${p95.toFixed(1)} ms (20 samples, budget ${budgetMs} ms).`,
);
assert.ok(p95 <= budgetMs, "Analysis exceeded the warm p95 budget");
