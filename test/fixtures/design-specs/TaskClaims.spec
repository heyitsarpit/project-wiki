spec TaskClaims
status        proposed
derives_from  [@plan.RebuildWorkflow.O1, @task.RebuildWorkflow.T1A]

requirements
    R1  Stable claim identity
        source  Agents and humans need to follow a task claim across workflow records.
                Moving a spec file must not change the claim's logical identity.
                Repository discovery supplies the physical path without storing it in the reference.
        must    Every task claim has one stable logical identity.
                References use that identity instead of embedding a file path.

    R2  Local and cross-file references
        source  A local requirement may be cited by another declaration in this spec.
        must    Same-file references use bare @<logical-id>; cross-file references remain qualified.

owner TaskClaims
    lifetime  one reference-resolution operation
    state     source file, local declaration index, resolved target

    invariants
        I1  every task claim has one stable identity [@R1, @R2]

operations
    resolveClaim(reference) -> Claim
        argument
            Logical references remain stable when a file moves.
            Repository discovery supplies the physical path without storing it in the reference.
        ensures  returns the claim identified by its logical reference
        fails    UnknownReference

algorithm
    resolve-reference
        1. Parse either bare @<logical-id> or the existing qualified @kind... form.
            Resolve bare references only in this source file; never guess a remote target.
            A qualified reference that resolves to this file is accepted and formats back to the bare form.
        2. Resolve bare local references against declarations in this file.
            Check that coverage.proven_by points only to local test declarations.
        3. Preserve top-level derives_from references for repository lookup after discovery.
            T2 discovers workflow artifacts and specs; T2A resolves the plan/task targets.
        4. Check local target kinds and return a local target or a diagnostic.
            The diagnostic names both the source and target logical IDs.

coverage
    @R1
        enforced_by  [@I1]
        proven_by    [@T1]
    @R2
        enforced_by  [@I1]
        proven_by    [@T1]

tests
    T1  Resolves the local claim identity and rejects unknown local declarations.
