spec MultipleCitations
status proposed
basis migration fixture
location src/multiple-citations.ts
requirements
    R1
        source migration input
        must reject multiple citation groups
    R2
        source migration input
        must reject IDs outside the citation
owner MigrationService
    invariants
        I1 Two trailing citations [R1] [R2]
        I2 A bare reference outside the citation R1 [R2]
        I3 An unfinished multiline citation [
            R1
        I4 An extra closing bracket [R1]]
        I5 An empty citation []
coverage
    R1
        enforced_by a prose mechanism
        proven_by T1
    R2
        enforced_by a prose mechanism
        proven_by T1
tests
    T1 a local test
