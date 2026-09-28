spec QualifiedReferences
status        proposed
basis         inferred
location      references
derives_from  [@plan.RebuildWorkflow.O1, @task.RebuildWorkflow.T1A23]

requirements
    R1
        source  the requirements introduce stable local declaration IDs
        must    references to those declarations retain their spec qualifier

    R2
        source      the coverage ledger records proof and open obligations
        must        each referenced target remain addressable without inference
        supersedes  [@R1]

open
    Q1  further proof for R2 is not available in this fixture

owner QualifiedOwner
    invariants
        I1  local requirement citations retain both spec and object identity [@R1, @R2]

coverage
    @R1
        enforced_by  [@I1]
        proven_by    [@T1]

    @R2
        enforced_by  [@I1]
        open_by      [@Q1]

tests
    T1  a local spec test is preserved as a qualified proof reference
