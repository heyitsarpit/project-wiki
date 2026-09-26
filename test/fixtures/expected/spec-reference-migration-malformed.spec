spec MalformedReferences
status proposed
basis migration fixture
location src/malformed-references.ts
requirements
    R1
        source malformed references
        must reject malformed arrays
    R2
        source malformed references
        must reject malformed arrays
        supersedes [R1,]
owner MigrationService
    invariants
        I1 A malformed reference input
coverage
    R1
        enforced-by a prose mechanism
        proven-by [@spec.MalformedReferences.X1]
tests
    T1 a local test
