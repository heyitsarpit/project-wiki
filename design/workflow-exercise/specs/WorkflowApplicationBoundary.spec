spec WorkflowApplicationBoundary
status       superseded
basis        inferred from existing behavior
location     src/workflow-application.ts
realized_by  src/workflow-application.ts
             src/workflow-query-service.ts
             src/checked-repository.ts
             src/repository-mutation.ts
provides     execute

requirements
    R1
        source  WorkflowRequest and WorkflowResult schemas are defined in 
                src/workflow-application.ts; argv and JSON entry points dispatch through 
                WorkflowApplicationService.
        must    Every admitted request is executed by the shared application service, and each 
                result matches its operation, resolves its repository root, and echoes requestId 
                only when supplied.

    R2
        source  executeWorkflowQuery checks repository discovery before list, show, and next; 
                invalid results carry diagnostics and omit partial query data.
        must    A query result is computed only from a complete checked repository snapshot; 
                invalid repository state returns diagnostics without partial rows.

    R3
        source  Mutation routes call existing application operations whose write path uses 
                executeRepositoryMutation in src/repository-mutation.ts.
        must    Every state-changing application route delegates repository locking, fresh snapshot 
                admission, proposed-state validation, guarded transaction, and postcondition 
                checking to the shared mutation coordinator.

open
    Q1  The repository has no separate accepted Spec for the checked snapshot or mutation 
        coordinator.
        assume  This Spec records only the public boundaries consumed by the application; specify 
                either internal owner separately only if it becomes an independent semantic slice.

model
    WorkflowRequest = {version: 1, op, root, requestId?, input}

    WorkflowResult = {version: 1, op, resolvedRoot, requestId?, ok, data | error}

    ApplicationBoundary = stateless request routing and result validation over existing core 
        capabilities

operations
    execute(request: WorkflowRequest) -> WorkflowResult
        requires   request passed the operation-specific schema
        ensures    returned result passes WorkflowResultSchema and its op matches the request
        completes  after one check, query, write, repair, or data operation returns

algorithm
    execute
        1. Resolve the request root.
        2. Dispatch to the existing check, query, create, edit, link, repair, or data operation.
        3. Encode and decode the returned value through WorkflowResultSchema and reject an 
            operation mismatch.
        4. Return the checked result to the argv or JSON transport.

composition
    flow
        argv or explicit JSON stdin -> typed WorkflowRequest -> application service -> existing 
            core operation -> schema-checked WorkflowResult -> transport renderer

    uses
        CheckedRepositorySnapshot
            kind      protocol
            found_in  src/checked-repository.ts
            role      supplies admitted artifacts, full diagnostics, validated index state, and 
                      reusable graph data to read operations
            reuse     reuse-as-is

        WorkflowQueryService
            kind      capability
            found_in  src/workflow-query-service.ts
            role      executes list, show, and next against checked repository admission
            reuse     reuse-as-is

        WorkflowArtifactCodec
            kind      transformer
            found_in  src/workflow-artifacts.ts
            role      owns artifact source projection, schema admission, and canonical encoding 
                      used by application routes
            reuse     reuse-as-is

        RepositoryMutationCoordinator
            kind      capability
            found_in  src/repository-mutation.ts
            role      owns the lock, fresh snapshot, proposal validation, guarded transaction, and 
                      postcondition for writes
            reuse     reuse-as-is

    boundaries
        argv and JSON adapters -> WorkflowApplicationService
            protocol  typed version-1 WorkflowRequest and WorkflowResult
            facts     JSON input is explicitly selected with --json; argv handlers build the same 
                      request family
            hides     transport parsing and result rendering from repository owners

        WorkflowApplicationService -> checked read and mutation capabilities
            protocol  operation-specific request and structured result
            facts     operation shape is schema-admitted and the application result is 
                      schema-checked
            hides     artifact parsing, graph algorithms, repository locking, and file transaction 
                      mechanics

coverage
    @R1
        enforced_by  WorkflowRequestSchema, WorkflowResultSchema, and checkedWorkflowResultFor
        proven_by    [@T1]

    @R2
        enforced_by  executeWorkflowQuery and the checked snapshot admission path
        proven_by    [@T2]

    @R3
        enforced_by  executeRepositoryMutation and the application write routes
        proven_by    [@T3]

attacks
    A1  A malformed or unsupported JSON request reaches repository operations.
        blocked_by  operation-specific request schema validation before service dispatch

    A2  A failed repository check is rendered alongside partial query rows.
        blocked_by  query admission returns diagnostics before constructing rows

    A3  A command implements its own lock or transaction sequence.
        blocked_by  state-changing routes delegate to the shared mutation coordinator

tests
    T1  Application request and result schemas, root metadata, and requestId behavior are checked 
        in src/test/workflow-application.test.ts and src/test/workflow-write-protocol.test.ts.
    T2  Query transports share outcomes and invalid repositories return diagnostics without partial 
        rows in src/test/workflow-query-protocol.test.ts.
    T3  Application write routes use the shared service and mutation sequencing/rollback are 
        checked in src/test/workflow-write-protocol.test.ts and 
        src/test/repository-mutation.test.ts.
