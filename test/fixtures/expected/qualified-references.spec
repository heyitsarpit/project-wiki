spec QualifiedReferences
status        proposed
basis         inferred
location      references
DERIVES_FROM  [@plan.RebuildWorkflow.O1, @task.RebuildWorkflow.T1A23]

requirements
    R1
        source  the requirements introduce stable local declaration IDs
        must    references to those declarations retain their spec qualifier

    R2
        source      the coverage ledger records proof and open obligations
        must        each referenced target remain addressable without inference
        supersedes  [@spec.QualifiedReferences.R1]

open
    Q1 further proof for R2 is not available in this fixture

owner QualifiedOwner
    invariants
        I1 local requirement citations retain both spec and object identity [@spec.QualifiedReferences.R1, @spec.QualifiedReferences.R2]

coverage
    @spec.QualifiedReferences.R1
        enforced-by  [@spec.QualifiedReferences.I1]
        proven-by    [@spec.QualifiedReferences.T1]

    @spec.QualifiedReferences.R2
        enforced-by  [@spec.QualifiedReferences.I1]
        open-by      [@spec.QualifiedReferences.Q1]

tests
    T1 a local spec test is preserved as a qualified proof reference
