spec LowercaseFields
status        proposed
basis         approved serialized keys
location      src/lowercase-fields.ts
realized_by   src/lowercase-fields.ts
derives_from  [@plan.RebuildWorkflow.O1, @task.RebuildWorkflow.T1]
provides      workflow_model

requirements
    R1
        source  Repository callers need one stable record vocabulary.
        must    Serialized keys use lowercase snake_case; realized-by remains ordinary prose.

    R2
        source  A proposed spec may retain open evidence.
        must    Open obligations remain attached to their requirement.

open
    Q1  an open obligation is retained until evidence is available

owner RecordReader
    lifetime  one reader service
    state     the current record snapshot

    invariants
        I1  readers preserve the stable record identity [@R1]

owner RecordWriter
    lifetime  one writer service
    state     the proposed record changes

    invariants
        I2  writers retain authored prose: realized-by is not a field alias [@R1]

operations
    record(value: Record) -> Receipt
        ensures  the receipt retains the record identity

composition
    uses
        RecordStore
            kind      service
            found_in  src/record-store.ts
            role      reads and writes spec records
            reuse     retain one repository-owned store

coverage
    @R1
        enforced_by  [@I1, @I2]
        proven_by    [@T1]

    @R2
        enforced_by  [@I1]
        open_by      [@Q1]

attacks
    A1  a stale write is rejected
        blocked_by  concurrent repository snapshot

tests
    T1  reads and writes retain stable record keys
