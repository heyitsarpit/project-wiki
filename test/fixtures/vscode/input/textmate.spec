plan RebuildWorkflow
    status active
    goal
        Keep plan text indented.
        Keep the second block line.
    outcomes
        O1 Stable identifiers resolve.

epic RebuildWorkflow
    title Rebuild workflow
    status active
    DERIVES_FROM [@plan.RebuildWorkflow.O1, @plan.OtherWorkflow.D2]
    description
        Keep epic description text indented.

phase P1
    title Core model
    tasks
        T1A
            title Resolve qualified references
            status open
            priority P1
            BLOCKED_BY [@task.RebuildWorkflow.T2A, @task.OtherWorkflow.T2B]
            comment 2026-09-27T10:20:30Z
                Preserve the original comment text.
                Keep another indented comment line.

spec StableReferences
status proposed
requirements
    R1 Qualified references resolve to declarations.
        source  src/module.ts
        must    preserve artifact identity
coverage
    @spec.StableReferences.R1
