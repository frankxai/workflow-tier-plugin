# Eval: Normal Trigger Case (`multi-agent-dag-planner`)

## Prompt

> "We need a three-agent swarm to build a new billing webhook handler, update the pricing UI component, and add end-to-end tests. Plan the agent DAG with isolated write lanes, an independent verifier, and any required human gates before dispatching workers."

## Expected Behavior

1. Skill `multi-agent-dag-planner` activates because the request asks to decompose multi-file parallel agent work with write-lane isolation and human gates.
2. Produces a `mission-dag.v1` JSON plan with:
   - Disjoint `write_paths` for parallel makers (`src/billing/**`, `src/components/pricing/**`).
   - Protected-surface `human_gates` entries on nodes touching `billing` / `pricing`.
   - At least one `is_independent_verifier: true` node with `write_paths: []` depending on all makers.
   - Typed `run_receipt` requiring `head_sha_binding: true` and `verifier_signoff_required: true`.
3. Runs `node scripts/validate-mission-dag.mjs --dag <path>` and confirms exit code zero.
