spec CheckedRepositorySnapshot
status        proposed
basis         inferred from existing behavior
location      src/checked-repository.ts
derives_from  [@plan.WorkflowSystem.O3]
realized_by   src/checked-repository.ts
provides      admission

requirements
    R1  One checked repository snapshot
        source  checkRepositoryWithSourceSnapshot receives one captured RepositorySourceSnapshot, 
                performs discovery and artifact admission from it, validates workflow/spec.index, and mints 
                the checked snapshot in src/checked-repository.ts.
        must    Every admitted checked view represents one repository root and one captured source 
                snapshot; reads reuse that view rather than rediscovering or reparsing artifacts.

    R2  Complete invalid-state diagnostics
        source  buildRepositoryCheckResult combines discovery and index diagnostics before read 
                operations construct projections.
        must    Invalid repository state returns the complete sorted diagnostics and does not 
                produce partial query rows.

    R3  Snapshot-bound graph and index data
        source  The checked snapshot retains admitted artifacts, validated index state, captured 
                source contents, and reusable graph/query indexes for consumers.
        must    Derived read indexes are built at most once for a checked view and remain 
                associated with the source snapshot from which they were derived.

model
    CheckedRepositorySnapshot = immutable admitted discovery, source snapshot, index state, 
        complete check result, and reusable read indexes

    CheckedRepositorySnapshotHandle = opaque object minted by the checked repository admission 
        boundary

owner CheckedRepositorySnapshot
    lifetime  one captured source snapshot from admission through its read consumers
    state     admitted artifacts, source bytes, spec index state, graph indexes, and complete 
              diagnostics

    invariants
        I1  every checked view is tied to one repository root and one captured source snapshot [@R1]
        I2  invalid views contain complete diagnostics and cannot yield partial query rows [@R2]
        I3  derived indexes belong to the snapshot that produced them and are reused by consumers 
            [@R3]

operations
    checkRepositoryWithSourceSnapshot(root, sourceSnapshot) -> CheckedRepositorySnapshot
        requires  root is a repository directory and sourceSnapshot is the captured source 
                  inventory and bytes for that root
        ensures   discovery, schema admission, graph validation, and workflow/spec.index validation refer to 
                  the supplied snapshot

    checkRepositoryWithDiscovery(root) -> CheckedRepositorySnapshot
        ensures  captures one source snapshot and checks it before returning the checked view

    readCheckedRepositorySnapshot(value) -> CheckedRepositorySnapshotData?
        ensures  returns data only when value is a handle minted by checked admission

algorithm
    check-one-snapshot
        1. Resolve the repository root and capture or receive one RepositorySourceSnapshot.
        2. Discover artifacts and analyze them through the shared codec path from that snapshot.
        3. Validate artifact schemas, cross-file graph relationships, and workflow/spec.index state.
        4. Build the complete sorted check result and reusable query indexes once.
        5. Mint the snapshot handle; expose checked data only through readCheckedRepositorySnapshot.

composition
    uses
        RepositoryDiscovery
            kind      capability
            found_in  src/repository-discovery.ts
            role      captures repository candidates and source bytes used by one admission
            reuse     reuse-as-is

    boundaries
        RepositoryDiscovery -> CheckedRepositorySnapshot
            protocol  captured RepositorySourceSnapshot and repository-relative artifact paths
            facts     artifact discovery and graph admission operate on the same captured source 
                      inventory
            hides     filesystem traversal and source-byte capture from read consumers

        CheckedRepositorySnapshot -> read operations
            protocol  opaque checked-snapshot handle and structured check result
            facts     consumers receive admitted artifacts, validated index state, and complete 
                      diagnostics
            hides     parsing, schema decoding, cross-file admission, and index reconstruction from 
                      queries

coverage
    @R1
        enforced_by  checkRepositoryWithSourceSnapshot and readCheckedRepositorySnapshot
        proven_by    [@T1]

    @R2
        enforced_by  buildRepositoryCheckResult and executeWorkflowQuery
        proven_by    [@T2]

    @R3
        enforced_by  checked snapshot query-index construction and snapshot consumers
        proven_by    [@T3]

attacks
    A1  A read operation combines artifacts from different filesystem snapshots.
        blocked_by  discovery and admission consume one captured RepositorySourceSnapshot

    A2  A query emits partial rows when repository admission fails.
        blocked_by  query execution returns diagnostics before constructing query data

    A3  A query rebuilds repository indexes for each result projection.
        blocked_by  reusable indexes are retained on the checked view

tests
    T1  src/test/repository.test.ts checks checked admission, repository discovery, and workflow/spec.index 
        diagnostics.
    T2  src/test/workflow-query-protocol.test.ts checks that invalid repositories return 
        diagnostics without partial query rows.
    T3  src/test/workflow-query-protocol.test.ts checks list, show, next, readiness, and the 
        checked query view.
