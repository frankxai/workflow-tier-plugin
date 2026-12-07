# Example Run: Multi-Agent DAG Planner

## Scenario

Add rate-limiting middleware and an admin metrics endpoint while keeping API, UI, and auth policy edits strictly isolated across parallel agents.

## Input Summary

- **Mission objective**: Add `/api/admin/rate-limits` handler, dashboard widget, auth policy rule, and integration tests.
- **Protected surfaces**: `src/auth/rate-limit-policy.ts` touches `auth`.
- **Target schema**: `schemas/mission-dag.v1.schema.json`.

## Generated Plan Summary

1. `spec-architect` writes `docs/specs/rate-limit-spec.md`.
2. Wave two runs three parallel makers with disjoint `write_paths`:
   - `api-maker` -> `["src/api/admin/rate-limits/**"]`
   - `ui-maker` -> `["src/components/admin/rate-limits/**"]`
   - `auth-maker` -> `["src/auth/rate-limit-policy.ts"]` with `human_gates` declaring `protected_surface: "auth"` and `approval_mechanism: "pr-gate"`.
3. `integration-test-maker` depends on all three makers and writes `["tests/integration/rate-limits/**"]`.
4. `independent-verifier` (`is_independent_verifier: true`, `write_paths: []`) depends on all five prior nodes.

## Validation Command

```bash
node scripts/validate-mission-dag.mjs --dag templates/dags/full-stack-feature-swarm.dag.json
```

Expected output confirms `1/1 ok`, prints the topological execution order, and verifies zero write-lane collisions.
