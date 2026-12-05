# Example Run: Fail-Closed Release Gate

## Scenario

Evaluate a PR that updates `src/auth/feature-policy.ts` alongside feature API and UI changes using `templates/dags/full-stack-feature-swarm.dag.json`.

## Input Summary

- **Mission DAG**: `templates/dags/full-stack-feature-swarm.dag.json`
- **Target commit**: `a1b2c3d4e5f6`
- **Receipt status**: `verifier_verdict: "pass"`, `test_summary: { passed: 24, failed: 0 }`
- **Protected-path gate**: `gate-auth-feature-policy` (`protected_surface: "auth"`) is still `pending`.

## Gate Evaluation

1. `node scripts/validate-mission-dag.mjs --dag templates/dags/full-stack-feature-swarm.dag.json` passes (`1/1 ok`).
2. `head_sha` matches `a1b2c3d4e5f6` and `independent-feature-verifier` has `write_paths: []` and `verifier_verdict: "pass"`.
3. Gate audit inspects `human_gate_decisions` and finds `gate-auth-feature-policy` in `pending` state.

## Resulting Output

- **Verdict**: `block`
- **Reason**: Protected surface `auth` (`src/auth/feature-policy.ts`) requires human approval on `gate-auth-feature-policy` before merge.
- **Next action**: Operator reviews diff and approves via `npm run gates:approve -- <gateId>` or PR review approval, then re-runs gate verification at the exact `head_sha`.
