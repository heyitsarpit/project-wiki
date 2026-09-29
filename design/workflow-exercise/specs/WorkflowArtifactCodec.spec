spec WorkflowArtifactCodec
status        proposed
basis         inferred from existing behavior
location      src/workflow-codec-analysis.ts
derives_from  [@plan.WorkflowSystem.O2]
realized_by   src/workflow-codec-analysis.ts
provides      analyze

requirements
    R1  One physical source parser per artifact kind
        source  Langium owns physical-line parsing and source ranges for Plan, Task, and Spec 
                documents; workflow-codec-analysis.ts is the shared entry for artifact analysis.
        must    Every artifact consumer uses the shared parser and source ranges; no parallel 
                physical-line parser is introduced.

    R2  One schema projection and validation path
        source  Artifact analysis projects parsed source through the Effect Schema models in 
                workflow-artifacts.ts and retains repository-relative paths and source locations 
                for diagnostics.
        must    Each parse projection is decoded once; schema shape and inferred TypeScript model 
                types have one authority.

    R3  Canonical formatting preserves authored text
        source  Artifact codecs own validated encoding and canonical formatting for Plan, Task, and 
                Spec records.
        must    Formatting preserves approved structure, authored multiline content, and line 
                endings required by the artifact contract.

model
    ArtifactAnalysis = parsed artifact kind, source layout and ranges, admitted model, and 
        structured diagnostics

    WorkflowArtifactCodec = shared parse projection, schema admission, encoding, and formatting 
        boundary

operations
    analyzeWorkflowDocumentArtifact(kind, filePath, source) -> ArtifactAnalysis
        requires  kind is plan, task, or spec and source is the original document text
        ensures   parser ranges, admitted model, and diagnostics refer to filePath and source

    encodeWorkflowArtifact(kind, model) -> string
        ensures  returns canonical artifact text admitted by the corresponding model schema

algorithm
    analyze-and-format
        1. Parse the source once through the generated Langium parser for its artifact kind.
        2. Project the parse result to the corresponding Effect Schema model once.
        3. Preserve source spans and repository-relative file identity in diagnostics.
        4. Encode admitted models through the same per-kind artifact codec and canonical formatter.

composition
    uses
        GeneratedWorkflowParser
            kind      transformer
            found_in  src/language/workflow.langium
            role      parses physical source lines and retains source locations
            reuse     reuse-as-is

        WorkflowArtifactModels
            kind      protocol
            found_in  src/workflow-artifacts.ts
            role      defines runtime schemas, model projections, validation, and canonical encoders
            reuse     reuse-as-is

    boundaries
        GeneratedWorkflowParser -> WorkflowArtifactCodec
            protocol  artifact kind, file path, and source text with parser ranges
            facts     each physical artifact document is parsed through its generated grammar
            hides     grammar mechanics from repository queries and mutation routes

        WorkflowArtifactCodec -> repository consumers
            protocol  admitted artifact model and structured path/span diagnostics
            facts     all consumers share one codec and schema boundary
            hides     parse projection, source-range mapping, and canonical formatting

coverage
    @R1
        enforced_by  analyzeWorkflowDocumentArtifact and generated Langium parsers
        proven_by    [@T1]

    @R2
        enforced_by  per-kind Effect Schema projection in src/workflow-artifacts.ts
        proven_by    [@T2]

    @R3
        enforced_by  per-kind encode and format functions
        proven_by    [@T3]

attacks
    A1  A consumer parses artifact lines independently and disagrees with the shared grammar.
        blocked_by  all consumers use WorkflowArtifactCodec

    A2  A parse result is projected or decoded more than once and diagnostics lose source ranges.
        blocked_by  the codec performs one projection and one schema decode while retaining ranges

    A3  A formatter changes authored multiline content outside the approved canonical structure.
        blocked_by  artifact codecs preserve authored bodies and are checked by round-trip fixtures

tests
    T1  src/test/workflow-artifacts.test.ts checks shared parsing, source diagnostics, and 
        canonical formatting across artifact kinds.
    T2  src/test/workflow-artifacts.test.ts checks schema admission and exact path and line 
        diagnostics.
    T3  src/test/workflow-artifacts.test.ts checks format round trips and preservation of authored 
        multiline text.
