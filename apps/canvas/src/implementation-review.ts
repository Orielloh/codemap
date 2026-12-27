import { type Proposal, ProposalError, transactionChanges } from "@codemap/air";
import { collection, record } from "./data.js";
import { button, el } from "./dom.js";
import { pathOf, type Workspace } from "./proposal-view.js";

async function resultSummary(draft: Proposal, raw: unknown) {
  const context = draft.base.context;
  if (!context || !record(raw)) throw new Error("Expected an indexed implementation report.");
  const {
    schemaVersion,
    scope,
    authorization,
    status,
    candidateRevision,
    baseline,
    candidate,
    structural,
  } = raw;
  const bytes = new TextEncoder().encode(JSON.stringify(draft.document(), null, 2));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const proposal = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  if (
    schemaVersion !== 1 ||
    scope !== "implementation-result" ||
    !record(authorization) ||
    authorization["proposal"] !== proposal ||
    authorization["version"] !== draft.head ||
    authorization["revision"] !== context.revision ||
    authorization["repository"] !== context.repository ||
    authorization["analyzer"] !== context.analyzer ||
    typeof authorization["suite"] !== "string"
  )
    throw new Error("This result does not match the exported draft and its indexed revision.");
  const changes = new Map(
    transactionChanges(draft).map((change) => [change.declaration, change.connection]),
  );
  if (
    status !== "verified-in-isolation" ||
    typeof candidateRevision !== "string" ||
    !/^sha256:[\da-f]{64}$/.test(candidateRevision) ||
    !record(structural) ||
    structural["passed"] !== true ||
    !collection(
      structural["operations"],
      ({ declaration, connection, conforms }) =>
        typeof declaration === "string" &&
        changes.has(declaration) &&
        changes.get(declaration) === connection &&
        conforms === true &&
        changes.delete(declaration),
    ) ||
    changes.size ||
    !record(baseline) ||
    !record(candidate) ||
    baseline["passed"] !== true ||
    candidate["passed"] !== true
  )
    throw new Error(
      "Expected a successful isolated verification with all operations accounted for.",
    );
  const before = baseline["tests"],
    after = candidate["tests"];
  if (
    !record(before) ||
    !record(after) ||
    typeof before["identity"] !== "string" ||
    !/^[a-f0-9]{64}$/.test(before["identity"]) ||
    before["identity"] !== after["identity"] ||
    typeof before["passed"] !== "number" ||
    !Number.isSafeInteger(before["passed"]) ||
    before["passed"] < 1 ||
    before["passed"] !== after["passed"] ||
    [before, after].some((test) => test["failed"] !== 0 || test["skipped"] !== 0)
  )
    throw new Error("Missing or inconsistent behavioral evidence.");
  return `${authorization["suite"]} · ${before["passed"]} passed on both revisions. All planned declarations matched in isolated revision ${candidateRevision.slice(7, 17)}.`;
}

export function reviewImplementation(view: Workspace, body: HTMLElement, signal: AbortSignal) {
  const { graph, draft } = view;
  body.append(el("h3", "", `Implementation · v${draft.head}`), el("p", "", draft.acceptance));
  if (view.locked || !graph) {
    body.append(
      el(
        "p",
        "validation caution",
        "Open the proposal against its live indexed revision to plan implementation.",
      ),
    );
    return;
  }
  let changes: ReturnType<typeof transactionChanges>;
  try {
    changes = transactionChanges(draft);
  } catch (error) {
    if (!(error instanceof ProposalError)) throw error;
    body.append(el("p", "validation caution", error.message));
    return;
  }
  body.append(el("h4", "", `Declarations · ${changes.length}`));
  for (const change of changes) {
    const link = graph.declarations.get(change.declaration);
    if (!link) throw new Error("Missing transaction evidence.");
    const detail = change.target ? `Redirect to ${pathOf(draft, change.target)}` : "Disconnect";
    const item = button(
      detail,
      () => view.show({ kind: "link", id: change.declaration }),
      "dependency",
    );
    item.prepend(
      el(
        "small",
        "",
        `${link.from.path} · offset ${link.declaration.range.start} · ${link.declaration.specifier}`,
      ),
    );
    body.append(item);
  }
  body.append(
    el("h4", "", "Local approval"),
    el(
      "p",
      "",
      "Export JSON to the checkout. Review the exact edits using the CodeMap CLI. Only approve after inspecting the source and the trusted test suite.",
    ),
  );
  const suite = el("select");
  suite.setAttribute("aria-label", "Behavioral suite");
  suite.append(new Option("Choose a behavioral suite", ""));
  for (const file of graph.files.values())
    if (/\.(test|spec)\.ts$/.test(file.path)) suite.append(new Option(file.path, file.path));
  const command = el("pre");
  const { repository, config } = graph.index;
  function prompt() {
    if (!suite.value) {
      command.textContent =
        "Choose an indexed .test.ts or .spec.ts suite that exercises the changed modules.";
      return;
    }
    const args = [repository, `codemap-proposal-v${draft.head}.json`, suite.value, config];
    command.textContent = args.every((arg) => /^[a-zA-Z0-9_./@-]+$/.test(arg))
      ? `node apps/cli/dist/transaction.js review ${args.join(" ")}`
      : "Pass the repository, exported proposal, suite and configuration as separate CLI arguments.";
  }
  suite.onchange = prompt;
  prompt();
  body.append(
    suite,
    command,
    el(
      "p",
      "",
      "Run from the checkout. For another project, use the absolute path to CodeMap’s transaction.js. The browser never runs project code.",
    ),
  );
  const picker = el("input");
  picker.type = "file";
  picker.accept = ".json";
  picker.hidden = true;
  const result = el(
    "div",
    "validation",
    "Load verification.json to inspect a reported result. Imported reports are unauthenticated and cannot approve or update this draft.",
  );
  result.setAttribute("role", "status");
  const open = button("Inspect verification JSON", () => picker.click(), "plain", "folder");
  picker.onchange = async () => {
    const file = picker.files?.[0];
    if (!file) return;
    open.disabled = true;
    try {
      if (file.size > 1024 * 1024) throw new Error("Report exceeds 1 MiB.");
      const summary = await resultSummary(draft, JSON.parse(await file.text()));
      if (!signal.aborted) result.textContent = "Imported report · Unauthenticated. " + summary;
    } catch (error) {
      result.textContent =
        error instanceof SyntaxError
          ? "Invalid report JSON."
          : error instanceof Error
            ? error.message
            : "Could not inspect this report.";
    } finally {
      picker.value = "";
      open.disabled = false;
    }
  };
  body.append(picker, open, result);
}
