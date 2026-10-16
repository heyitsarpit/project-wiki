# Write Specs

## Contract

- State behavior that should remain true after the motivating task ends.
- Describe inputs, outputs, failures, invariants, and boundaries that matter.
- Use precise terms. Define ambiguity with an example or rule.
- Keep Plan rationale and task progress in their owning artifacts.
- Include only sections that serve the contract. Do not fill sections for completeness.

## Requirements and evidence

- Give each requirement one independently checkable claim.
- In `source`, identify the actual basis. Mark inference and assumptions explicitly.
- In `must`, state the required behavior. Separate it from today's implementation.
- Tests describe checks. Writing a test entry does not mean the test was run or passed.
## Invariants

- Put module-wide guarantees under top-level `invariants`; use owner invariants for scoped guarantees.
- Both forms may coexist. Keep I IDs unique across the whole Spec and preserve existing IDs/scopes.
- Cite supported requirements from each invariant. Coverage may cite either form through `enforced_by`.
- Keep algorithms and code composition in code or design documents; state the observable guarantee.

## Coverage

- Every requirement needs one coverage row.
  Name the enforcement mechanism honestly. Label planned mechanisms as proposed.
- Each row needs exactly one evidence lane: `proven_by` or `open_by`.
  For pending implementation or verification, use `open_by` with a local `Q`, `FB`, or `RK` ID.
- `open_by` is allowed only while status is `proposed`.
  Do not mark the Spec accepted while obligations remain open.

Metadata statuses: `proposed`, `accepted`, `superseded`.
Use `proposed` until the contract is accepted. Acceptance does not mean implementation is complete.
Set `realized_by` only for actual implementation locations.

## Syntax starter

```text
spec Recovery
status proposed
basis Supplied recovery brief
location src/recovery.ts
requirements
    R1 Expired links offer recovery
        source The supplied brief asks for recovery without losing account data.
        must An expired link must offer a request for another link.
    R2 Recovery preserves account data
        source The supplied brief forbids account-data changes during recovery.
        must Requesting another link must not change account data.
open
    Q1 Implement and verify the recovery behavior.
invariants
    I1 Requesting another link leaves account data unchanged. [@R2]
coverage
    @R1
        enforced_by Proposed expiry handler; not implemented.
        open_by [@Q1]
    @R2
        enforced_by [@I1], enforcing implementation unresolved.
        open_by [@Q1]
tests
    T1 Proposed check: an expired link offers another link request.
    T2 Proposed check: account data is unchanged after a recovery request.
```

`location` can identify the intended subject. Explain if the location is proposed.
Do not add `realized_by` for a proposed file.

## Detail and examples

- Add examples, tables, resources, and notes beneath the relevant supported record.
- Use `open` for unresolved Spec questions when suitable. Follow existing syntax.
- Requirements use stable `R` IDs. Tests use stable `T` IDs.
- Local references use `@R1` or `@T1`. Use qualified references across files.
- Preserve existing IDs. A reference to a test is not proof of execution.

Read an existing Spec before adding advanced sections such as coverage or composition.
Use CLI validation to check syntax. Do not invent fields to match a preferred prose template.
