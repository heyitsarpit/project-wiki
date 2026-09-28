spec WorkflowFormatting
status    proposed
basis     T1L formatting example
location  test/fixtures/input/workflow-formatting.spec

requirements
    R1  Stable claim identity
        source  agreed naming rule
        must    each reference uses one stable identity

    R2  Claim ownership
        source      accepted workflow model
        must        every runtime claim has one owner
        supersedes  [@R1]

owner ExecutionRun
    lifetime  one execution of one plan
    state     active step, status, confirmation

    invariants
        I1  a failed step ends the execution [@R1]
        I2  at most one operation is active [@R2]

owner ConfirmationPoller
    lifetime  one bounded confirmation wait
    state     deadline, transaction, observed status

    invariants
        I3  every confirmation ends before its deadline [@R2]

operations
    execute()
        argument
            Plan and progress arrive at the call boundary.
            The caller does not own executor state.
        ensures  one terminal result is returned [@R1]

coverage
    @R1
        enforced_by  owner-scoping assertions
        proven_by    [@T1]

    @R2
        enforced_by  independent owner declarations
        proven_by    [@T2]

tests
    T1  owner invariants remain attached to their services
    T2  operation arguments remain scoped to their declaration
