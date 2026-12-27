export interface DiagnosticRule {
  readonly category: "Cohesion" | "Coupling" | "Redundancy" | "Boundary" | "Contribution";
  readonly severity: "Required" | "Review" | "Information";
  readonly confidence: "Verified" | "Candidate" | "Declared" | "Unknown";
  readonly evidence: "Index" | "Syntax" | "Policy" | "Trace";
  readonly caveat: string;
  readonly action: string;
  readonly verify: string;
}

const boundary = {
  category: "Boundary",
  confidence: "Verified",
  evidence: "Policy",
  caveat:
    "This compares direct resolved declarations, including types. An obsolete rule or a necessary adapter can explain the crossing.",
  action:
    "Check the rule owner and route the dependency through the approved contract if required.",
  verify:
    "Rebuild both sides, run integration tests and confirm the prohibited declarations are absent.",
} as const;
const cohesion = {
  category: "Cohesion",
  evidence: "Index",
  caveat:
    "Directories can intentionally group independent adapters or tests. Connectivity cannot establish a shared responsibility.",
  action: "Compare ownership and reasons for change before moving files.",
  verify: "Check public imports and run each affected component’s tests.",
} as const;

export const diagnosticRules = {
  crossing: {
    category: "Boundary",
    severity: "Information",
    confidence: "Verified",
    evidence: "Index",
    caveat:
      "Directory edges show integration points. A directory is not proof of a protected domain.",
    action:
      "Check the target entry points against their documented contracts. Declare prohibited directions only with owner agreement.",
    verify: "Exercise the public contracts and run package import checks.",
  },
  checked: {
    ...boundary,
    severity: "Information",
    caveat:
      "No prohibited resolved declarations were found. Unresolved, dynamic and transitive relationships remain outside this check.",
    action: "Keep the rule aligned with ownership changes.",
    verify: "Test a prohibited import fixture and verify both endpoints remain indexed.",
  },
  denied: { ...boundary, severity: "Required" },
  advisory: { ...boundary, severity: "Review" },
  unchecked: {
    ...boundary,
    severity: "Information",
    confidence: "Unknown",
    caveat: "No indexed path matched one side of the rule. This does not establish compliance.",
    action: "Check the selected project, spelling and ownership paths.",
    verify: "Repeat with both sides indexed and a prohibited import fixture.",
  },
  disconnected: { ...cohesion, severity: "Review", confidence: "Candidate" },
  connected: { ...cohesion, severity: "Information", confidence: "Verified" },
  cycle: {
    category: "Coupling",
    severity: "Review",
    confidence: "Verified",
    evidence: "Index",
    caveat: "A static cycle can be type-only. It does not establish an initialization failure.",
    action:
      "Inspect the participating declarations. Consider extracting a shared contract if initialization or independent changes are difficult.",
    verify: "Check emitted imports, test initialization in both orders and rerun cycle detection.",
  },
  peers: {
    category: "Coupling",
    severity: "Information",
    confidence: "Verified",
    evidence: "Index",
    caveat:
      "Fan counts exclude self and unresolved targets. Shared contracts and composition roots often have many peers.",
    action: "Inspect which contracts change together before separating dependencies.",
    verify: "Compare distinct peers after any change and run consumer contract tests.",
  },
  similar: {
    category: "Redundancy",
    severity: "Review",
    confidence: "Candidate",
    evidence: "Syntax",
    caveat:
      "Matching normalized bodies may bind different providers, defaults, privileges or failure policies. Sharing can create a new failure dependency.",
    action:
      "Compare the highlighted implementations and callers. Extract only a genuinely shared rule, or preserve intentional separation.",
    verify:
      "Compare outputs, errors, side effects and authorization behavior on the same representative inputs.",
  },
  wrapper: {
    category: "Redundancy",
    severity: "Review",
    confidence: "Candidate",
    evidence: "Syntax",
    caveat:
      "A forwarding wrapper can intentionally stabilize a public API, narrow types or decouple callers from an internal module.",
    action: "Check whether callers need this indirection or can invoke the target directly.",
    verify:
      "Check public exports, types and consumer tests before inlining or removing the wrapper.",
  },
  flow: {
    category: "Contribution",
    severity: "Information",
    confidence: "Verified",
    evidence: "Trace",
    caveat:
      "Membership records static reachability from a declared entry. Runtime dispatch and external consumers can change actual participation.",
    action: "Follow the trace and inspect unresolved sites and branch conditions.",
    verify: "Exercise each applicable path and compare observed calls against the static trace.",
  },
  role: {
    category: "Contribution",
    severity: "Information",
    confidence: "Declared",
    evidence: "Policy",
    caveat:
      "A declared responsibility is an owner statement. It does not prove that the implementation fulfills it.",
    action: "Confirm the owner and the operational or external entry point.",
    verify: "Run the corresponding contract, scheduled job or recovery exercise.",
  },
  missingRole: {
    category: "Contribution",
    severity: "Review",
    confidence: "Unknown",
    evidence: "Policy",
    caveat: "The file may belong to a different project or may have moved.",
    action: "Check the selected project and role path with its owner.",
    verify: "Confirm the declared file appears in the intended index and exercise its entry point.",
  },
  missingEntry: {
    category: "Contribution",
    severity: "Review",
    confidence: "Unknown",
    evidence: "Policy",
    caveat:
      "The named entry is absent or unsupported in this scope. Its participants remain unknown.",
    action: "Check the configured file, symbol and selected project.",
    verify: "Trace the corrected entry and compare with an independently reviewed workflow.",
  },
  unmapped: {
    category: "Contribution",
    severity: "Information",
    confidence: "Unknown",
    evidence: "Trace",
    caveat:
      "Trace gaps, omitted entries and unmodeled framework dispatch can hide contributions. This is not evidence of dead code.",
    action:
      "Check named entry points, infrastructure roles, public APIs and runtime registrations.",
    verify: "Extend coverage and exercise suspected entry points before changing ownership.",
  },
  noConsumer: {
    category: "Contribution",
    severity: "Information",
    confidence: "Unknown",
    evidence: "Index",
    caveat:
      "No other indexed module declares this dependency. External callers, scripts, tests, injection or configuration may still load it.",
    action:
      "Check public exports, startup, operational jobs and feature flags. Record known responsibilities.",
    verify:
      "Confirm with owners, integration fixtures and runtime coverage before considering removal.",
  },
} as const satisfies Record<string, DiagnosticRule>;
