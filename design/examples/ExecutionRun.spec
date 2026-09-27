spec TransactionExecution
status       proposed

requirements
    R1  Ordered step execution
        must Every step executes from left to right, with only the current step active.
    R2  Terminal step failure
        must A failed step ends execution and no later step begins.
    R3  Bounded confirmation
        must A confirming step reaches a terminal status within a bounded wait.
    R4  Exact execution success
        must ExecutionSuccess is returned only after every step succeeds.

owner ExecutionRun
    lifetime  one execution of one TransactionPlan
    state     current step index, current StepStatus, active confirmation

    invariants
        I1 every step before the current step is Succeeded                 [R1 R2]
        I2 every step after the current step is Idle or Preparing          [R1 R2]
        I3 at most one wallet or chain operation is active                 [R1]
        I4 a Failed step is terminal for the entire plan                   [R2 R4]
        I5 ExecutionSuccess returns exactly when every step succeeded      [R4]
        I6 bounded confirmation cannot leave a step permanently Confirming [R3]

owner ConfirmationPoller
    lifetime  one bounded confirmation wait for one submitted transaction
    state     transaction hash, polling deadline, observed chain status

    invariants
        I7 confirmation reaches Succeeded or Failed before its deadline   [R3]
