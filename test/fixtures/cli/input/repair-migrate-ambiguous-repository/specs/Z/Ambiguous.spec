spec AmbiguousMigration
status proposed
basis migration fixture
location src/ambiguous.ts
implements R1
depends prior design work
requirements
    R1
        source migration input
        must not infer a relationship kind
owner MigrationService
    invariants
        I1 An invariant declaration
coverage
    R1
        enforced-by explanatory prose mentions I1 in passing
        proven-by T1
tests
    T1 a local test
