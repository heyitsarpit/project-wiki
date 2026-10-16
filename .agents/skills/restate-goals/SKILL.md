---
name: restate-goals
description: >-
  Restate the user's goal and underlying problem in your own words.
  Use when asked to check understanding, when intent is unclear, or when scope changes materially.
---

# Restate goals

## Purpose

Make the agent's understanding visible before it commits to the wrong problem.
Describe the user's intent. Do not merely repeat their proposed implementation.

## Procedure

1. Read the request and relevant conversation. Preserve accepted corrections.
2. State the goal, current problem, and desired result in your own words.
3. Name material constraints and uncertainty. Distinguish facts from inference.
4. Ask one focused question only if a missing answer changes the work.
5. Incorporate corrections. Continue authorized work when the intent is already clear.

## Output

Use at most five short bullets:

- Goal: what the user wants to achieve, and for whom.
- Problem: what currently prevents that result.
- Success: the observable change that would satisfy the request.
- Constraints: scope, exclusions, and accepted choices that matter.
- Uncertainty: the consequential point that remains unresolved, if any.

Omit empty bullets. Use plain words and short sentences.
Do not invent a motive, success metric, deadline, or product requirement.
Label an inferred motive as an interpretation, not a fact.

## Boundaries

- Skip routine edits whose intent is already clear. Do not repeat this on every turn.
- Restate the goal separately from a proposed solution or implementation plan.
- A restatement does not grant permission or establish a settled decision.
- Do not demand confirmation merely to repeat authorization already given.
- When intent conflicts, keep dependent work pending and advance independent work.

## Workflow use

Invoke at intake, after a major correction, or when implementation drifts from the goal.
Keep the Plan's goal and outcomes consistent with the corrected understanding.
Preserve unresolved questions. Do not silently convert them into decisions.
Use workflow-cli for mechanical artifact edits when available.
