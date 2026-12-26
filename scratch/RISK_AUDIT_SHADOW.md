# Risk Based Audit Foundation: Shadow Mode

This tool is an advisory audit report. It never chooses or skips a test, changes an inspection command, or authorizes a merge or push. The effective risk is always `R3`, Full Inspection remains required, and test skipping is always false.

## Declared change contract

Before editing, write a JSON declaration outside the repository. It names the target and base, TASK branch, complete allowed path list, purpose, exclusions, and risks. Preserve the declaration file and its SHA256 separately from the audited Git tree. Run:

```sh
node scratch/risk_audit_shadow.mjs \
  --declaration /path/to/change-declaration.json \
  --declaration-sha256 <sha256> \
  --receipt /path/to/full-inspection.receipt.json
```

The audit hashes canonical pretty-printed JSON (two-space indentation and a trailing newline). A changed declaration digest blocks the report. Because both the declaration and digest can be changed by an actor with access to their storage, this is tamper evidence only when the digest is independently preserved.

The compared change set is the Git diff from the recorded base through the current working tree, plus non-ignored untracked files. A file is allowed only when its exact repository-relative path was declared. Deletions, renames, protected-path changes, changes to this audit mechanism, and removed or weakened registered tests are reported. The test registry is checked against its base version.

## Impact and risk

Static relative import edges are scanned from both the recorded base and current HEAD. Reverse reachability is reported as direct dependents and transitive dependents. Registered tests in those sets are candidate tests for comparison with the Full Inspection results. If a relative dependency cannot be resolved or a non-literal dynamic import is seen, analysis is incomplete and the candidate risk becomes R3.

R0 suggests documentation or no executable change. R1 suggests source-only change. R2 suggests a workflow, dependency, or test-catalog change. R3 applies to protection changes, audit changes, incomplete impact analysis, weakened registration, invalid evidence, or invalid authorization/base state. These are candidates with reasons, not permissions or proof of safety.

## Receipt and self-protection limits

The Receipt check compares its PASS/clean fields, task HEAD and tree, target branch, and base SHA with the locally observed state. This checks consistency, not who produced the receipt or whether the runner was trustworthy. The existing reuse verifier remains the authority for its own reuse conditions; this audit does not expand them.

Self-audit cannot reliably establish its own integrity, validate a compromised Git executable or host, see undeclared effects outside the repository, resolve runtime-loaded modules, or prove generated-code and external-service behavior. Changes to the audit itself therefore require independent review and existing Full Inspection. Static dependency results are advisory, and dynamic dependencies can be missed.

## Safety boundary

The tool is shadow-only. Its output can be compared with Full Inspection counts and receipts, but it does not invoke or replace Full Inspection. A missing or malformed receipt blocks the report. Existing registry checks, linter, CI, and integration gates remain unchanged.
