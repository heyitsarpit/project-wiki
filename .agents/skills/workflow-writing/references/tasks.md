# Write Tasks

## Scope

- Title the action and subject: "Handle expired login links."
- Bound the work so it can be completed and reviewed independently.
- Include exclusions only when they prevent a likely misunderstanding.
- Split work when parts have separate acceptance, ownership, or blockers.
- Describe parent tasks as coordination scope. Put executable work in leaf tasks.

## Starting context

- Include relevant entry points, prior art, resources, and decisions.
- Distinguish known paths from suggested paths. Do not claim proposed files already exist.
- Link to authoritative intent or contracts. Avoid copying entire Plans or Specs.
- State blockers as relationships. Do not hide them only in prose.
- Keep prose headings optional. Choose the structure that makes this task usable.

## Acceptance

- State observable behavior or verifiable results.
- Cover meaningful failures and boundary cases.
- Name the evidence needed. Do not claim it exists before it does.
- Avoid "works correctly," "fully tested," or implementation steps as sole acceptance.
- Separate requirements from optional improvements.

## Progress and completion

- Use comments for progress, discoveries, and handoff facts.
- Keep the description current. Do not turn it into a chronological transcript.
- Record what was checked and any remaining limits before marking done.
- Capture discovered work as a new task when it has separate scope.
- Never mark implementation done merely because a Plan or Spec was written.

## Example text

```text
description
    Add recovery for expired links.

    Context:
    - The supplied brief requires account data to remain unchanged.
    - Suggested entry point: the login recovery handler. Confirm its path first.
acceptance
    - An expired link offers a request for another link.
    - Recovery does not change account data.
    - Repeated requests follow the agreed retry policy.
    - Automated checks cover expiry and the retry boundary.
```
