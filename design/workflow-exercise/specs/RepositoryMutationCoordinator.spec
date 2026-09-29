spec RepositoryMutationCoordinator
status        proposed
basis         inferred from existing behavior
location      src/repository-mutation.ts
derives_from  [@plan.WorkflowSystem.O4]
realized_by   src/repository-mutation.ts
provides      mutate

requirements
    R1  One serialized mutation sequence
        source  executeRepositoryMutation acquires the repository lock before capturing source 
                files and keeps it through proposal validation, file transaction, and postcondition 
                checks.
        must    Every repository mutation uses one coordinator-owned lock and one fresh checked 
                snapshot; the lock remains held until the operation completes.

    R2  Validate the full proposed repository before writing
        source  Mutation routes build proposed FileChange values from the checked snapshot and the 
                coordinator validates the resulting repository view before applyFileTransaction.
        must    The coordinator refuses invalid post-state and does not write any proposed changes.

    R3  Guard writes against source drift
        source  Before and after transaction callbacks compare the captured repository source 
                snapshot and mutation targets against current filesystem state.
        must    A write preserves non-target source bytes and candidate inventory consistency; 
                conflicting external changes are not overwritten.

    R4  Report the implemented recovery boundary
        source  applyFileTransaction attempts rollback after handled failures, preserves 
                recoverable material when rollback is incomplete, and has no crash journal.
        must    Handled failures report rollback outcomes; interruption or power loss is not 
                claimed to be crash-atomic and requires manual stage/backup inspection.

model
    MutationProposal = proposed FileChange values, post-state validator, transaction options, and a 
        postcondition

    MutationResult = operation-specific result returned after transaction postcondition verification

owner RepositoryMutationCoordinator
    lifetime  one repository mutation from lock acquisition through postcondition verification
    state     repository lock, fresh source snapshot, checked view, proposal, and guarded 
              transaction result

    invariants
        I1  the repository lock is acquired before source discovery and remains held through 
            mutation completion [@R1]
        I2  proposed repository state is fully checked before any target is written [@R2]
        I3  drift assertions protect non-target source bytes and candidate-path inventory [@R3]
        I4  caught commit failures attempt rollback; interrupted transactions may leave stage or 
            backup files for manual inspection [@R4]

operations
    executeRepositoryMutation(root, propose, options) -> MutationResult
        requires  propose constructs a pure proposal from the coordinator's checked snapshot
        ensures   proposal validation succeeds, guarded changes apply, and the postcondition is 
                  verified before returning

algorithm
    execute-one-mutation
        1. Resolve the repository root and acquire its persistent repository-scoped writer lock.
        2. Capture a fresh source snapshot only after the lock is held.
        3. Build and admit a checked repository view from the captured snapshot.
        4. Ask the mutation route to construct a pure FileChange proposal from that view.
        5. Validate the complete proposed repository state before applying the changes.
        6. Recheck captured source state, apply the guarded transaction, then recheck the source 
            snapshot and mutation targets.
        7. Verify the operation postcondition and return its structured result while still holding 
            the lock.

composition
    uses
        RepositoryLock
            kind      capability
            found_in  src/repository-lock.ts
            role      serializes repository mutations using a persistent per-user lock keyed by the 
                      resolved repository root
            reuse     reuse-as-is

        GuardedFileTransaction
            kind      capability
            found_in  src/file-transaction.ts
            role      stages path changes, rejects conflicting targets, and attempts rollback on 
                      handled failures
            reuse     reuse-as-is

        CheckedRepositorySnapshot
            kind      protocol
            found_in  specs/CheckedRepositorySnapshot.spec
            role      supplies the fresh admitted view used to construct and validate a proposal
            reuse     reuse-as-is

    boundaries
        RepositoryMutationRoute -> RepositoryMutationCoordinator
            protocol  pure proposal callback and structured operation result
            facts     the route supplies changes and a post-state validator, not a second lock or 
                      transaction
            hides     writer-lock lifetime, snapshot admission, drift checks, guarded file 
                      installation, and postcondition sequencing

        RepositoryMutationCoordinator -> GuardedFileTransaction
            protocol  repository root, validated FileChange array, and read-snapshot assertions
            facts     targets are checked against captured source bytes and complete repository 
                      admission precedes writes
            hides     staging, backup naming, install ordering, and rollback bookkeeping from 
                      operation routes

coverage
    @R1
        enforced_by  executeRepositoryMutation and withRepositoryLock
        proven_by    [@T1]

    @R2
        enforced_by  proposal.validate before applyFileTransaction
        proven_by    [@T2]

    @R3
        enforced_by  assertRepositorySourceChanges and assertMutationTargets
        proven_by    [@T3]

    @R4
        enforced_by  applyFileTransaction rollback and cleanup result
        proven_by    [@T4]

attacks
    A1  A route writes from a stale or unchecked repository view.
        blocked_by  the coordinator captures and checks a fresh snapshot after acquiring the lock

    A2  A route commits an invalid proposed repository.
        blocked_by  full post-state validation runs before the file transaction

    A3  A transaction overwrites an external edit to a non-target source file.
        blocked_by  full-snapshot drift assertions run before and after the transaction

    A4  A caller assumes interrupted multi-path commits are crash-atomic.
        blocked_by  rollback guarantees are limited to handled failures and recovery files remain 
                    inspectable

tests
    T1  src/test/repository-mutation.test.ts checks lock, snapshot, proposal, transaction, and 
        postcondition sequencing.
    T2  src/test/repository-mutation.test.ts checks refusal of invalid proposed repository state 
        before writes.
    T3  src/test/file-transaction.test.ts checks drift, target guards, and preservation of external 
        content.
    T4  src/test/file-transaction.test.ts checks handled failure rollback and recovery material.
