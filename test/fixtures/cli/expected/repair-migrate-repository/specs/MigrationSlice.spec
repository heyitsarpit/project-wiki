spec MigrationSlice
status        proposed
basis         migration fixture
location      src/migration.ts
derives_from  [@plan.Roadmap.O1, @task.Roadmap.T1A]

requirements
    R1
        source  migration input
        must    preserve existing behavior

    R2
        source      migration input
        must        retain provenance
        supersedes  [@R1]

    R3
        source  migration input
        must    retain prose enforcement

open
    RK1  Review migration

owner MigrationService
    invariants
        I1  The converter retains local requirement citations [@R1, @R2]
        I2  A second mechanism may appear in an enforcement list

coverage
    @R1
        enforced_by  [@I1], constructor pipeline
        proven_by    [@T1, @T2]

    @R2
        enforced_by  [@I1, @I2], and handoff state
        open_by      [@RK1]

    @R3
        enforced_by  repository review
        proven_by    
                     [@T2]

tests
    T1  migration preserves local references
    T2  migration retains existing arrays
