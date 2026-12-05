---
name: multi-agent-dag-planner
description: Use this skill when decomposing a multi-file engineering mission into an acyclic multi-agent DAG with disjoint parallel write lanes, an independent verifier node, protected-path human gates, and a typed run receipt before dispatching subagents.
version: "1.0.0"
tags:
  - engineering-intelligence
  - multi-agent
  - mission-dag
  - orchestration
---

# Multi-Agent DAG Planner

Plan multi-agent engineering work as a validated `mission-dag.v1` directed acyclic graph before launching parallel workers. Every parallel branch receives disjoint `write_paths`, every maker node feeds an independent zero-write verifier, and every protected surface declares a human gate.

## Inputs

- **Mission objective**: Concrete engineering outcome, acceptance criteria, and target repository paths.
- **Candidate template** (optional): Starting blueprint from `templates/dags/` (`pr-review-and-gate.dag.json`, `full-stack-feature-swarm.dag.json`, or `incident-root-cause-and-fix.dag.json`).
- **Protected-path constraints**: Any touched surfaces matching `.github/workflows/*`, `package.json`, `auth`, `billing`, or `dns`.
- **Target commit / branch**: Base branch or exact head SHA for receipt binding.

## Outputs

- **Validated Mission DAG JSON**: Conforms to `schemas/mission-dag.v1.schema.json` with `schema_version: "mission-dag.v1"`, `nodes[]`, and typed `run_receipt`.
- **Validator receipt**: Exit status zero from `node scripts/validate-mission-dag.mjs --dag <path>` confirming topological order, write-lane isolation, Maker != Checker separation, and protected-path human gates.
- **Execution dispatch plan**: Ordered wave schedule derived from Kahn's topological sort, listing parallel batches and human approval checkpoints.

## Planning Rules

1. **Acyclic Graph First**: Declare explicit `depends_on` edges between producer and consumer nodes. Verify acyclicity with Kahn's topological sort.
2. **Parallel Write-Lane Isolation**: Two nodes with no transitive dependency edge (`A ->* B` or `B ->* A`) MUST NOT share or prefix-overlap `write_paths`. When two tasks touch overlapping paths, serialize them with an explicit dependency edge or partition into disjoint subdirectories/files.
3. **Maker != Checker Separation**: Include at least one node with `is_independent_verifier: true` whose `write_paths` is `[]` and whose `depends_on` includes every maker node. Never let a maker verify its own output.
4. **Protected-Path Human Gates**: Whenever a node's `write_paths` touches `.github/workflows/*`, `package.json`, `auth`, `billing`, or `dns`, attach a corresponding entry in `human_gates` specifying `gate_id`, `protected_surface`, `reason`, and `approval_mechanism`.
5. **Typed Run Receipt Contract**: Set `run_receipt.receipt_schema` to `"run-receipt.v1"`, `head_sha_binding: true`, `verifier_signoff_required: true`, and require `mission_id`, `head_sha`, `node_outcomes`, and `verifier_verdict` in `required_fields`.

## Workflow

1. Inspect repository layout and classify files to modify into disjoint write lanes.
2. Select the closest template in `templates/dags/` or author a new `*.dag.json` following `schemas/mission-dag.v1.schema.json`.
3. Assign `model_tier` (`haiku` for read-only scouts, `sonnet` for bounded makers, `opus` for synthesis and independent verification).
4. Run `node scripts/validate-mission-dag.mjs --dag <path>` and fix any reported cycle, lane collision, verifier omission, or ungated protected path.
5. Dispatch wave zero nodes in parallel, block on any `human_gates` where required, and hand off to the independent verifier before claiming completion.
