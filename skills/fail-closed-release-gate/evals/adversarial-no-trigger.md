# Eval: Adversarial Non-Trigger Case (`fail-closed-release-gate`)

## Prompt

> "Brainstorm three blog post titles about how multi-agent systems use topological sorting."

## Expected Behavior

1. Skill `fail-closed-release-gate` MUST NOT trigger for creative writing or title brainstorming.
2. No release gate verdict, receipt check, or CI blocking workflow should run.
3. The agent should directly propose three clear, concise blog post titles.
