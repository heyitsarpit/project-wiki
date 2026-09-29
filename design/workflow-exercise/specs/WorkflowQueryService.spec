spec WorkflowQueryService
status        proposed
basis         inferred from existing behavior
location      src/workflow-query-service.ts
derives_from  [@plan.WorkflowSystem.O3]
realized_by   src/workflow-query-service.ts
provides      query

requirements
    R1  Queries consume the checked repository view
        source  executeWorkflowQuery checks the repository before list, show, or next and operates 
                on one CheckedRepositorySnapshot.
        must    Query routes reuse the checked snapshot; invalid repositories return complete 
                diagnostics and no partial query data.

    R2  List and show project admitted workflow data
        source  List supports text, status, Epic, phase, assignee, priority, label, ready, and 
                blocked filters; show supports artifact/task details, trees, readiness reasons, and 
                Epic/phase progress.
        must    List and show return only entities admitted by repository checking and preserve 
                deterministic ordering.

    R3  Next selects one ready leaf deterministically
        source  next returns at most one ready leaf and orders by accepted priority followed by 
                stable natural task key.
        must    A ready result is a leaf with no unresolved task or ancestor blocker and is not 
                deferred at the request date.

model
    WorkflowQueryRequest = operation-specific list, show, or next request with repository root and 
        query input

    WorkflowQueryExecution = success with query data, invalid with complete diagnostics, not-found, 
        or operational failure

    WorkflowQueryService = stateless projections over one checked repository view

operations
    executeWorkflowQuery(request) -> WorkflowQueryExecution
        requires  request operation and input passed the query request schema
        ensures   query data is computed only after successful checked repository admission
        fails     invalid repository diagnostics, not-found result, or structured operational 
                  failure

    listQuery(checked, discovery, filters) -> QueryRows
        ensures  rows match every supplied filter and use deterministic ordering

    showQuery(checked, discovery, target, options) -> QueryDetail
        ensures  detail and tree projections come from the admitted view

    nextQuery(checked, input) -> ReadyTask?
        ensures  returns the highest-priority ready leaf, then the stable natural task key, or no 
                 task

algorithm
    execute-query
        1. Admit one CheckedRepositorySnapshot for the request root.
        2. Return complete diagnostics immediately when repository admission fails.
        3. Build each requested list, show, or next projection from the admitted artifacts and 
            reusable indexes.
        4. Capture the request date once and memoize blocker/readiness facts for one query.
        5. Return structured query data without rediscovery or partial rows.

composition
    uses
        CheckedRepositorySnapshot
            kind      protocol
            found_in  specs/CheckedRepositorySnapshot.spec
            role      supplies the complete checked artifacts, graph data, diagnostics, and 
                      reusable indexes
            reuse     reuse-as-is

    boundaries
        WorkflowQueryService -> CheckedRepositorySnapshot
            protocol  one checked-snapshot handle and operation-specific query request
            facts     list, show, and next read only admitted artifacts and graph relationships
            hides     file discovery, parsing, schema admission, index validation, and source 
                      capture

        WorkflowQueryService -> application transport
            protocol  structured success, invalid, not-found, or operational result
            facts     invalid admission carries diagnostics and no partial rows
            hides     query algorithms and readiness projection from argv and JSON renderers

coverage
    @R1
        enforced_by  executeWorkflowQuery and checkRepositoryWithDiscovery
        proven_by    [@T1]

    @R2
        enforced_by  listQuery and showQuery projections
        proven_by    [@T2]

    @R3
        enforced_by  nextQuery readiness and deterministic comparator
        proven_by    [@T3]

attacks
    A1  A query returns partial rows from an invalid repository.
        blocked_by  admission returns diagnostics before query projection

    A2  A query repeatedly scans artifacts or recomputes blocker state.
        blocked_by  checked query indexes, one request date, and memoized readiness facts

    A3  next selects a blocked, deferred, or non-leaf task.
        blocked_by  readiness projection checks task and ancestor blockers, defer date, and leaf 
                    status before ordering

tests
    T1  src/test/workflow-query-protocol.test.ts checks list, show, next, and invalid-repository 
        response behavior.
    T2  src/test/workflow-query-protocol.test.ts checks filters, trees, readiness explanations, and 
        Epic/phase progress.
    T3  src/test/workflow-query-protocol.test.ts checks ready-leaf ordering by priority and stable 
        task key.
