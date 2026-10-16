---
name: test-audit
description: >-
  Evaluate tests when writing, changing, reviewing, or auditing them.
  Protect meaningful contracts and remove redundant proof only after evidence-based review.
---

# Test audit

Adapted from OpenClaw's test-audit. See [source and changes](references/provenance.md).

## Select the mode

- Authoring: apply before adding or changing a test.
- Audit: inspect a bounded test area. Start read-only.
- Campaign: audit a whole subsystem. Read [campaign](references/campaign.md) first.

Optimize confidence. Deletion count is not a success metric.
A request to add tests does not authorize a broad cleanup campaign.

## Authoring gate

Answer before writing:

1. Which observable behavior, invariant, or independent contract does this protect?
2. Which credible regression makes it fail?
3. Why would existing coverage miss that regression?
4. Does it require a production seam used only by tests? Test a real boundary instead.

Prefer extending the primary owner's table or fixture over duplicating its proof.
Another layer needs a distinct risk, such as transport, persistence, or lifetime behavior.
For a bug, show the test failing on pre-fix code for the intended reason and passing after repair.
Do not use a mock that implements the behavior the production owner must provide.

## Suspicious patterns

- Assertion-free probes, self-comparisons, and expected output computed by the tested helper.
- Source greps, copied inventories, and private call-shape checks without an independent contract.
- Repeated proof of the same behavior at multiple layers or through identical mocks.
- Test-only exports, wrappers, globals, and dead production paths kept alive by tests.
- Fixtures that supply the ordering, receipt, or persisted state the owner should produce.

Also check negative controls and test names. A test must reach the behavior it claims to prove.
A behavior-preserving refactor should not break a behavior test.
A suspicious pattern is a review signal, not sufficient evidence for deletion.

## Retention bar

Keep independent proof of:

- Public APIs, protocols, storage, migrations, security, and platform behavior.
- Configuration, defaults, stable prompt bytes, packaging, and release contracts.
- Generated cross-language output and intentional architecture boundaries.
- Observable ordering and regressions with credible failure cases.
- Static contracts whose source check survives an identifier-only refactor.

Slow or static is not a deletion reason. A failing baseline may reveal a product defect.
Reproduce the failure. Do not delete the test to make the suite green.

## Audit evidence

Read applicable repository instructions, the complete test, and its production owner.
Inspect entry points, callers, dependencies, overlapping tests, CI routing, and relevant history.
For dependency-backed claims, read the dependency's source or types.

Record each candidate before editing:

- Test name, location, actual failure detected, and non-test callers of its seam.
- Stronger remaining proof, or the evidence that no contract needs proof.
- History explaining why the test or seam exists.
- Production simplification unlocked, risk, and focused validation command.

If any evidence is missing, retain the candidate pending investigation.
Consolidate assertions into their keeper before deleting the redundant test.
Remove obsolete test-only seams only after checking production callers.

## Validation and handoff

1. Pin the baseline. Separate existing failures from failures introduced by the change.
2. Finish edits before launching proof. Run owner tests and relevant sibling tests.
3. Exercise the real command or user flow when removing source greps or static assertions.
4. Run formatting and required repository gates. Inspect the diff and coverage preservation.
5. Report retained contracts, removed duplication, actual proof, risks, and landing state.

Use the repository's test runner and review process. Do not assume OpenClaw tooling exists.
Commit, publish, or merge only within the authorization already given.

## Workflow use

Run the authoring gate during implementation, before each test is written.
Run audit during review when test quality or duplication is in scope.
Keep missing proof visible in task acceptance and proposed Spec evidence lanes.
Do not mark a task complete or a Spec proven because a test exists but has not run.
