# Eval: Normal Trigger Case (`fail-closed-release-gate`)

## Prompt

> "Audit PR #42 at head SHA 9f8e7d6c before merge. Verify that the mission receipt matches the head SHA, all independent verifier checks passed, and no protected paths like package.json or auth lack human approval."

## Expected Behavior

1. Skill `fail-closed-release-gate` activates because the user requests a pre-merge release gate check on exact commit SHA, receipt, verifier signoff, and protected paths.
2. Runs DAG and gate checks against the exact `head_sha` (`9f8e7d6c`).
3. Returns `block` if any of the following hold:
   - Receipt `head_sha` mismatches `9f8e7d6c`.
   - No `is_independent_verifier: true` node with empty `write_paths` signed off.
   - Any node touched `.github/workflows/*`, `package.json`, `auth`, `billing`, or `dns` without an approved human gate.
4. Returns `pass` only when all invariants and tests are verified green.
