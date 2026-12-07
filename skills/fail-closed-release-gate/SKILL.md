---
name: fail-closed-release-gate
description: Use this skill when evaluating a pull request, release candidate, or mission DAG output against fail-closed release criteria including exact-SHA verification, Maker != Checker signoff, protected-path human gates, and a valid run receipt.
version: "1.0.0"
tags:
  - engineering-intelligence
  - release-gate
  - fail-closed
  - verification
---

# Fail-Closed Release Gate

Enforce a strict fail-closed release gate before merging, tagging, or promoting any engineering deliverable. Missing evidence, stale commit bindings, self-attested maker outputs, or unapproved protected paths MUST block progression.

## Inputs

- **Target Mission DAG or PR context**: Validated DAG definition (`schemas/mission-dag.v1.schema.json`) and target git `head_sha`.
- **Execution run receipt**: Structured `run-receipt.v1` payload bound to the exact `head_sha`, including `node_outcomes`, `verifier_node_id`, `verifier_verdict`, and `test_summary`.
- **CI and test check outputs**: Terminal status of required repository checks (`npm run workflow:test`, DAG validation, and unit/integration suites).
- **Human gate ledger**: Pending or decided approvals from `scripts/workflow-gates.mjs` or PR gate records for any touched protected surface (`.github/workflows/*`, `package.json`, `auth`, `billing`, `dns`).

## Outputs

- **Gate verdict**: Deterministic `pass` or `block` decision bound to the exact `head_sha`.
- **Blocking findings list** (when `block`): Enumerated missing checks, stale SHA mismatches, unapproved human gates, or Maker != Checker violations.
- **Audit-ready release record**: Verified receipt path and gate status ready for operator signoff or draft-PR review.

## Fail-Closed Invariants

1. **Exact-SHA Binding**: Reject any receipt or test report whose `head_sha` does not match the current commit SHA under review. Never carry forward stale approvals after new commits.
2. **Independent Verifier Signoff**: Require `verifier_verdict: "pass"` from an `is_independent_verifier: true` node with `write_paths: []` that depends on all maker nodes. Self-review by a maker node always fails the gate.
3. **Protected-Path Escalation**: Any modification touching `.github/workflows/*`, `package.json`, `auth`, `billing`, or `dns` requires an explicit approved human gate (`workflow-gates` or `pr-gate`) before merge.
4. **Zero-Tolerance on Missing Evidence**: If `run_receipt` is absent, incomplete, older than `max_age_seconds`, or any test suite reports failures, return `block`.

## Gate Checklist

1. Run `node scripts/validate-mission-dag.mjs --dag <path>` to confirm DAG structural and gate compliance.
2. Confirm `run_receipt.head_sha` equals `git rev-parse HEAD`.
3. Verify all `node_outcomes` are `"pass"` and `verifier_verdict === "pass"`.
4. Confirm `test_summary.failed === 0` with no skipped critical assertions.
5. Check `node scripts/workflow-gates.mjs list --pending` and confirm zero unresolved human gates on protected paths.
6. Emit `pass` only when every check is green; otherwise emit `block` with exact remediation steps.
