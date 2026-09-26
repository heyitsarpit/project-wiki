spec UnresolvedMigration
status proposed
basis migration fixture
location src/unresolved.ts
requirements
    R1
        source migration input
        must identify the missing target
        supersedes R99
owner MigrationService
coverage
    R1
        enforced-by a prose mechanism
        proven-by T1
tests
    T1 a local test
