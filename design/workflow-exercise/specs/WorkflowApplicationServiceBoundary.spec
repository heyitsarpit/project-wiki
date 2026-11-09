spec WorkflowApplicationServiceBoundary
status        proposed
basis         inferred from existing behavior
location      src/workflow-application.ts
derives_from  [@plan.WorkflowSystem.O5]
realized_by   src/workflow-application.ts
provides      execute

requirements
    R1  One typed application contract for argv and JSON
        source  WorkflowRequest and WorkflowResult schemas are defined in 
                src/workflow-application.ts; the argv and explicit JSON stdin entry points dispatch 
                through WorkflowApplicationService.
        must    Every admitted request is executed by the shared application service, and each 
                handled result matches the request operation, carries the resolved repository root 
                in root, and echoes requestId only when supplied.

    R2  Query routes use the checked query boundary
        source  Query operations delegate to WorkflowQueryService, which checks repository 
                admission before list, show, or next projections.
        must    Invalid repository state returns complete diagnostics and no partial query rows.

    R3  Mutation routes use the shared coordinator
        source  State-changing application operations delegate their file changes to 
                executeRepositoryMutation.
        must    Every state-changing route uses the shared lock, fresh checked snapshot, 
                proposed-state validation, guarded transaction, and postcondition verification.

model
    WorkflowRequest = versioned operation-specific request with root, optional requestId, and typed 
        input

    WorkflowResult = versioned operation-specific response with root, optional echoed requestId, 
        and success data or structured error

    WorkflowApplicationService = stateless request routing and result validation over existing 
        repository operations

operations
    execute(request: WorkflowRequest) -> WorkflowResult
        requires  request passes its operation-specific request schema
        ensures   returned result passes WorkflowResultSchema, matches the request operation, and 
                  preserves root and optional requestId

algorithm
    execute
        1. Resolve the request root and validate the operation-specific input.
        2. Dispatch to the existing check, query, write, repair, or data operation.
        3. Validate the structured result through WorkflowResultSchema and reject an operation 
            mismatch.
        4. Return the checked result to the argv or explicit JSON transport.

composition
    flow
        argv or explicit JSON stdin -> typed WorkflowRequest -> WorkflowApplicationService -> 
            existing operation -> schema-checked WorkflowResult -> transport renderer

    uses
        WorkflowQueryService
            kind      capability
            found_in  specs/WorkflowQueryService.spec
            role      owns list, show, and next semantics over the checked repository view
            reuse     reuse-as-is

        CheckedRepositorySnapshot
            kind      protocol
            found_in  specs/CheckedRepositorySnapshot.spec
            role      defines the single admitted repository view consumed by read operations
            reuse     reuse-as-is

        RepositoryMutationCoordinator
            kind      capability
            found_in  specs/RepositoryMutationCoordinator.spec
            role      owns lock, fresh snapshot, proposal validation, guarded transaction, and 
                      write postconditions
            reuse     reuse-as-is

        WorkflowArtifactCodec
            kind      transformer
            found_in  specs/WorkflowArtifactCodec.spec
            role      owns the shared physical parser, source analysis, schema admission, and 
                      canonical artifact formatting used by repository operations
            reuse     reuse-as-is

    boundaries
        argv and explicit JSON adapters -> WorkflowApplicationService
            protocol  typed version-1 WorkflowRequest and WorkflowResult
            facts     JSON stdin is enabled only by --json; argv handlers produce the same 
                      operation request family
            hides     transport parsing and output rendering from repository owners

        WorkflowApplicationService -> query and mutation operations
            protocol  operation-specific request and structured result
            facts     query and write behavior delegates to their checked owner boundaries
            hides     query algorithms, artifact decoding, repository locking, and transaction 
                      mechanics from transport adapters

coverage
    @R1
        enforced_by  WorkflowRequestSchema, WorkflowResultSchema, and checkedWorkflowResultFor
        proven_by    [@T1]

    @R2
        enforced_by  WorkflowQueryService and the checked repository admission path
        proven_by    [@T2]

    @R3
        enforced_by  executeRepositoryMutation and application write routes
        proven_by    [@T3]

attacks
    A1  A malformed or unsupported JSON request reaches repository operations.
        blocked_by  operation-specific schema validation before application dispatch

    A2  A failed repository check is rendered alongside partial query rows.
        blocked_by  query admission returns diagnostics before constructing rows

    A3  A command introduces its own lock or file transaction sequence.
        blocked_by  state-changing routes delegate to RepositoryMutationCoordinator

tests
    T1  src/test/workflow-application.test.ts and src/test/workflow-write-protocol.test.ts check request/result 
        schemas, root metadata, and optional requestId behavior.
    T2  src/test/workflow-query-protocol.test.ts checks argv and JSON query parity and no partial rows for invalid 
        repositories.
    T3  src/test/repository-mutation.test.ts and src/test/workflow-write-protocol.test.ts check shared mutation 
        sequencing and write-route protocol behavior.
