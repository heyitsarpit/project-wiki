spec MigrationSlice
status proposed
basis migration fixture
location src/migration.ts
DERIVES_FROM [@plan.Roadmap.O1, @task.Roadmap.T1A]
requirements
    R1
        source migration input
        must preserve existing behavior
    R2
        source migration input
        must retain provenance
        supersedes [@spec.MigrationSlice.R1]
    R3
        source migration input
        must retain prose enforcement
open
    RK1 Review migration
owner MigrationService
    invariants
        I1 The converter retains local requirement citations [@spec.MigrationSlice.R1, @spec.MigrationSlice.R2]
        I2 A second mechanism may appear in an enforcement list
coverage
    @spec.MigrationSlice.R1
        enforced-by [@spec.MigrationSlice.I1], constructor pipeline
        proven-by [@spec.MigrationSlice.T1, @spec.MigrationSlice.T2]
    @spec.MigrationSlice.R2
        enforced-by [@spec.MigrationSlice.I1, @spec.MigrationSlice.I2], and handoff state
        open-by [@spec.MigrationSlice.RK1]
    @spec.MigrationSlice.R3
        enforced-by repository review
        proven-by
            [@spec.MigrationSlice.T2]
tests
    T1 migration preserves local references
    T2 migration retains existing arrays
