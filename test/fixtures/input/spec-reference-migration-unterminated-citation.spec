spec UnterminatedCitation
status proposed
basis migration fixture
location src/unterminated.ts
requirements
    R1
        source migration input
        must reject an unfinished citation
owner MigrationService
    invariants
        I1 An unfinished invariant citation [R1
coverage
    R1
        enforced_by a prose mechanism
        proven_by T1
tests
    T1 a local test
