# ADR 0007 · Local, revision-bound implementation

Keep the browser and index server read-only. Use a separate local CLI command as the authority to approve a reviewed source plan and run a named, trusted behavioral suite. No proposal field, repository instruction, web request or prior result grants that authority. Bind approval to the checkout, full revision, selected design, concrete edits, test and execution policy. Check freshness again after testing. An approval fingerprint identifies reviewed content. It is neither a signature nor a substitute for local account access control.

Use a private source copy, including uncommitted captured inputs. A Git worktree would require a commit and could omit local inputs. In-place writes would expose unrelated work to partial changes. Only exact indexed TypeScript declaration removals and redirects with existing destinations have deterministic edits here. Refuse unsupported or ambiguous operations as a unit. Port labels alone cannot define a new implementation. Keep nominal contracts and prose acceptance checks subject to engineering review.

Run a named Node test suite against the baseline and candidate in separate, bounded processes with restricted filesystem permissions. Only use trusted checkouts and suites. No package scripts, dependency installation, shell commands or untrusted execution during indexing or review. Re-read the staged files and independently reconstruct their static architecture. Report structural and behavioral results separately. Never promote a copy to the checkout.

Keep a recovery record outside the working copy. Require expected file contents for recovery and re-read the restored revision. If recovery encounters conflicting data, preserve it, identify the workspace and report the failure. Filesystem recovery cannot reverse external effects.

Accept after testing stale or altered approvals, valid redirects, compound operations, structural failure, an apparently successful structural change with a failing behavioral suite, empty or failed baselines, recovery conflicts and source isolation.
