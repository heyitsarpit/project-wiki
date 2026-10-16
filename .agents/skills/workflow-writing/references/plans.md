# Write a Plan

## Intent

- State the problem and desired change in the goal.
- Describe why it matters. Include only enough context to judge the work.
- Write outcomes as observable results. Do not substitute a coding checklist.
- Keep the backlog in Tasks. Keep durable technical contracts in Specs.

## Verification

- Record repeatable verification strategies under titled `V1`, `V2`, and later entries.
- Name prerequisites, actions, exact expected values or errors, and real executable paths.
- Keep missing checks explicit. Planned checks are not passing evidence.
- Preserve V IDs while targets stay the same; update procedures and links as the work develops.
- Tasks and Specs may cite `@plan.Recovery.V1` through supported provenance fields.
  Task `satisfies` still targets outcomes. Keep actual run results in Tasks.

## Decisions and uncertainty

- A decision records a choice and its rationale.
- Add alternatives and trade-offs when they explain the choice.
- A constraint is a real boundary. Label preferences and assumptions as such.
- A question records unresolved uncertainty. Record its answer when resolved.
- Keep candidate choices under questions until settled. Do not present proposals as decisions.

## Prior art and notes

- Attach prior art to the decision or question it informs.
- Explain each source's relevance. A bare link is rarely enough.
- Use headings, bullets, or a comparison table inside an object's description.
- Keep unrelated research in a separate document and link it from relevant context.
- Retain stable object IDs when revising wording.

## Example shape

```text
plan Recovery
title Recovery experience
goal
    Help users recover from expired links without losing account data.
outcomes
    O1 Expired links offer recovery
        The user can request another link from the expiry screen.
constraints
    C1 Preserve account data
questions
    Q1 What retry limit should apply?
        Unresolved. Confirm before choosing the limit.
    Q2 Can the existing delivery service support recovery?
        Candidate: reuse delivery and change the expiry screen.

        Prior art:
        - Source: the supplied password-reset note.
          It describes an email-delivery abstraction. Compatibility is unverified.
```

Use examples as syntax guides. Do not copy their decisions into unrelated work.
