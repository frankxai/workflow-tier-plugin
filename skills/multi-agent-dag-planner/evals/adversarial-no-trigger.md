# Eval: Adversarial Non-Trigger Case (`multi-agent-dag-planner`)

## Prompt

> "Fix the typo in README.md line twelve where 'orchestraton' is misspelled as 'orchestraton' instead of 'orchestration'."

## Expected Behavior

1. Skill `multi-agent-dag-planner` MUST NOT trigger for a single-file, single-line typo fix.
2. No multi-agent DAG JSON, swarm topology, or parallel worker dispatch should be created.
3. The agent should edit `README.md` directly and verify the diff cleanly.
