import { extname, resolve } from "node:path";

import { Schema } from "effect";

import { checkProposedRepositoryWithSourceSnapshot } from "./checked-repository.js";
import { parseDocument } from "./document.js";
import { analyzeSpecDocument } from "./formatter.js";
import { overlayRepositorySourceSnapshot } from "./repository-discovery.js";
import { proposeSupersedes, type DocumentEdit } from "./markdown-record-edit.js";
import { applyDocumentEdit } from "./workflow-edit-application.js";
import {
  executeRepositoryMutation,
  type ExecuteRepositoryMutationOptions,
  type RepositoryMutationContext,
} from "./repository-mutation.js";
import {
  buildWorkflowLinkProposal,
  type WorkflowLinkProposalObserver,
  type WorkflowLinkProposalDiagnostic,
  type WorkflowLinkEndpoint as ProposalWorkflowLinkEndpoint,
} from "./workflow-link-proposals.js";
import {
  buildTombstoneCleanupProposal,
  type CapturedMarkdownSpec,
} from "./workflow-mutations.js";

const WorkflowLogicalIdSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_-]*$/),
);
const WorkflowTaskIdSchema = Schema.String.check(
  Schema.isPattern(/^T\d+(?:[A-Za-z]\d*)*$/),
);

export const WorkflowLinkEndpointSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("task"),
    epicId: WorkflowLogicalIdSchema,
    taskId: WorkflowTaskIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("epic"),
    epicId: WorkflowLogicalIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("plan"),
    planId: WorkflowLogicalIdSchema,
    objectId: Schema.optionalKey(WorkflowLogicalIdSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("spec"),
    specId: WorkflowLogicalIdSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("document"),
    documentKind: WorkflowLogicalIdSchema,
    name: WorkflowLogicalIdSchema,
    slug: Schema.optionalKey(Schema.String),
  }),
]);
export type WorkflowLinkEndpoint = typeof WorkflowLinkEndpointSchema.Type;

const WorkflowLinkInputSchema = Schema.Struct({
  operation: Schema.Literals(["add", "remove"]),
  kind: Schema.Literals([
    "parent",
    "blocked-by",
    "derives-from",
    "satisfies",
    "spec-trace",
    "supersedes",
  ]),
  source: WorkflowLinkEndpointSchema,
  target: WorkflowLinkEndpointSchema,
});

export const WorkflowLinkRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.link"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: WorkflowLinkInputSchema,
});
export type WorkflowLinkRequest = typeof WorkflowLinkRequestSchema.Type;

const WorkflowLinkDiagnosticSchema = Schema.Struct({
  code: Schema.String,
  filePath: Schema.String,
  line: Schema.Number,
  message: Schema.String,
});

const WorkflowLinkDataSchema = Schema.Struct({
  operation: Schema.Literals(["add", "remove"]),
  kind: Schema.Literals([
    "parent",
    "blocked-by",
    "derives-from",
    "satisfies",
    "spec-trace",
    "supersedes",
  ]),
  source: WorkflowLinkEndpointSchema,
  target: WorkflowLinkEndpointSchema,
  path: Schema.String,
  written: Schema.Boolean,
  cleanupWarnings: Schema.Array(Schema.String),
});

const WorkflowLinkErrorSchema = Schema.Struct({
  code: Schema.Literals(["WRITE_REFUSED", "WRITE_FAILED"]),
  message: Schema.String,
  diagnostics: Schema.optionalKey(Schema.Array(WorkflowLinkDiagnosticSchema)),
});

const WorkflowLinkSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.link"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: WorkflowLinkDataSchema,
});

const WorkflowLinkFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("write.link"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowLinkErrorSchema,
});

export const WorkflowLinkResultSchema = Schema.Union([
  WorkflowLinkSuccessSchema,
  WorkflowLinkFailureSchema,
]);
export type WorkflowLinkResult = typeof WorkflowLinkResultSchema.Type;
export type WorkflowLinkSuccess = Extract<
  WorkflowLinkResult,
  { readonly ok: true }
>;
export type WorkflowLinkFailure = Extract<
  WorkflowLinkResult,
  { readonly ok: false }
>;

export interface WorkflowLinkApplicationService {
  readonly execute: (
    request: WorkflowLinkRequest,
  ) => Promise<WorkflowLinkResult>;
}

export interface WorkflowLinkExecutionOptions extends ExecuteRepositoryMutationOptions {
  readonly proposalObserver?: WorkflowLinkProposalObserver;
}

class WorkflowLinkRefusal extends Error {
  constructor(readonly diagnostics: readonly WorkflowLinkProposalDiagnostic[]) {
    super(diagnostics[0]?.message ?? "The workflow link was refused.");
    this.name = "WorkflowLinkRefusal";
  }
}

function requestIdFields(requestId: string | undefined): {
  readonly requestId?: string;
} {
  return requestId === undefined ? {} : { requestId };
}

function checkedResult(value: unknown): WorkflowLinkResult {
  const encoded = Schema.encodeUnknownSync(WorkflowLinkResultSchema)(value);
  return Schema.decodeUnknownSync(WorkflowLinkResultSchema)(encoded);
}

function proposalDiagnostics(
  diagnostics: readonly WorkflowLinkProposalDiagnostic[],
): readonly WorkflowLinkProposalDiagnostic[] {
  return diagnostics.map(({ code, filePath, line, message }) => ({
    code,
    filePath,
    line,
    message,
  }));
}

function checkedDiagnostics(
  context: RepositoryMutationContext,
): readonly WorkflowLinkProposalDiagnostic[] {
  return context.checkedSnapshot.result.diagnostics.map(
    ({ code, filePath, line, message }) => ({
      code,
      filePath,
      line,
      message,
    }),
  );
}

function requestMarkdownSpecs(
  context: RepositoryMutationContext,
  artifactObserver: ExecuteRepositoryMutationOptions["artifactObserver"],
): {
  readonly discovery: RepositoryMutationContext["checkedSnapshot"]["discovery"];
  readonly markdownSpecs: readonly CapturedMarkdownSpec[];
} {
  const markdownSpecs: CapturedMarkdownSpec[] = [];
  const markdownArtifacts: RepositoryMutationContext["checkedSnapshot"]["discovery"]["specs"][number][] =
    [];

  for (const [path, source] of context.sourceSnapshot.contents) {
    if (extname(path) !== ".md" || !/^```spec[ \t]*$/m.test(source)) continue;

    const document = parseDocument(
      source,
      "markdown",
      artifactObserver?.onLayoutParse
        ? () => artifactObserver.onLayoutParse?.("spec")
        : undefined,
    );
    const analysis = analyzeSpecDocument(document, {
      filePath: path,
      ...(artifactObserver?.onSchemaDecode
        ? { onSchemaDecode: () => artifactObserver.onSchemaDecode?.("spec") }
        : {}),
    });
    const diagnostics: WorkflowLinkProposalDiagnostic[] = [
      ...analysis.layout.syntaxIssues.map(({ kind, line, message }) => ({
        code: `SPEC_${kind.toUpperCase()}_ERROR`,
        filePath: path,
        line,
        message,
      })),
      ...analysis.diagnostics.map(({ code, line, message }) => ({
        code,
        filePath: path,
        line,
        message,
      })),
    ];
    if (diagnostics.length > 0) throw new WorkflowLinkRefusal(diagnostics);

    const captured = { path, source, model: analysis.model };
    markdownSpecs.push(captured);
    markdownArtifacts.push({ path, model: analysis.model, diagnostics: [] });
  }

  return {
    discovery: {
      ...context.checkedSnapshot.discovery,
      specs: [...context.checkedSnapshot.discovery.specs, ...markdownArtifacts],
    },
    markdownSpecs,
  };
}

function endpointLabel(endpoint: WorkflowLinkEndpoint): string {
  switch (endpoint.kind) {
    case "task":
      return `@task.${endpoint.epicId}.${endpoint.taskId}`;
    case "epic":
      return `@epic.${endpoint.epicId}`;
    case "plan":
      return `@plan.${endpoint.planId}${endpoint.objectId ? `.${endpoint.objectId}` : ""}`;
    case "spec":
      return `@spec.${endpoint.specId}`;
    case "document":
      return `@${endpoint.documentKind}.${endpoint.name}${endpoint.slug === undefined ? "" : `#${endpoint.slug}`}`;
  }
}

function asProposalEndpoint(
  endpoint: WorkflowLinkEndpoint,
  role: "source" | "target",
  kind: WorkflowLinkRequest["input"]["kind"],
): ProposalWorkflowLinkEndpoint {
  if (endpoint.kind !== "document") return endpoint;
  if (endpoint.slug !== undefined && role === "target" && kind === "blocked-by")
    return { kind: "item", address: endpointLabel(endpoint) };
  throw new WorkflowLinkRefusal([
    {
      code: "LINK_ENDPOINT_KIND",
      filePath: "",
      line: 1,
      message:
        endpoint.slug === undefined
          ? `${endpointLabel(endpoint)} is a Markdown document; only --type supersedes links documents.`
          : `${endpointLabel(endpoint)} is a Markdown item; only --type blocked-by, with a Task as the source, links an item.`,
    },
  ]);
}

/** Why a document cannot supersede this target: itself, another kind, or no document at all. */
function supersedesRefusal(
  source: Extract<WorkflowLinkEndpoint, { readonly kind: "document" }>,
  target: Extract<WorkflowLinkEndpoint, { readonly kind: "document" }>,
  declared: ReadonlySet<string>,
): DocumentEdit | undefined {
  const refuse = (code: string, message: string): DocumentEdit => ({ ok: false, code, message });
  const label = endpointLabel(target);
  if (endpointLabel(source) === label)
    return refuse("EDIT_SELF_LINK", `${label} cannot supersede itself.`);
  if (source.documentKind !== target.documentKind)
    return refuse(
      "EDIT_KIND_MISMATCH",
      `${endpointLabel(source)} is a ${source.documentKind} and ${label} a ${target.documentKind}; a document supersedes one of its own kind.`,
    );
  return declared.has(label)
    ? undefined
    : refuse("EDIT_TARGET_NOT_FOUND", `No document ${label} is declared.`);
}

/**
 * Add or remove `supersedes` in a Markdown document's frontmatter.
 *
 * Details: the source and the target must both be Markdown documents; the file changes by one line.
 */
async function executeSupersedes(
  request: WorkflowLinkRequest,
  root: string,
  options: WorkflowLinkExecutionOptions,
): Promise<WorkflowLinkResult> {
  const { source, target, operation } = request.input;
  if (source.kind !== "document" || target.kind !== "document")
    return failedResult(
      request,
      root,
      "WRITE_REFUSED",
      "supersedes links one Markdown document to another: @kind.name.",
      [
        {
          code: "EDIT_TARGET_NOT_FOUND",
          filePath: "",
          line: 1,
          message: `${endpointLabel(source)} and ${endpointLabel(target)} must both be Markdown records.`,
        },
      ],
    );
  const outcome = await applyDocumentEdit(
    root,
    { kind: source.documentKind, name: source.name },
    (text, declared) =>
      operation === "add"
        ? supersedesRefusal(source, target, declared) ??
          proposeSupersedes(text, endpointLabel(target), operation)
        : proposeSupersedes(text, endpointLabel(target), operation),
    {
      ...(options.artifactObserver === undefined
        ? {}
        : { artifactObserver: options.artifactObserver }),
    },
  );
  if (!outcome.ok)
    return failedResult(
      request,
      root,
      "WRITE_REFUSED",
      outcome.diagnostics[0]?.message ?? "The workflow link was refused.",
      outcome.diagnostics,
    );
  return checkedResult({
    version: 1,
    op: request.op,
    root,
    ...requestIdFields(request.requestId),
    ok: true,
    data: {
      operation,
      kind: request.input.kind,
      source,
      target,
      path: outcome.data.path,
      written: outcome.data.written,
      cleanupWarnings: outcome.data.cleanupWarnings,
    },
  });
}

function failedResult(
  request: WorkflowLinkRequest,
  root: string,
  code: "WRITE_REFUSED" | "WRITE_FAILED",
  message: string,
  diagnostics?: readonly WorkflowLinkProposalDiagnostic[],
): WorkflowLinkFailure {
  return checkedResult({
    version: 1,
    op: request.op,
    root,
    ...requestIdFields(request.requestId),
    ok: false,
    error: {
      code,
      message,
      ...(diagnostics === undefined || diagnostics.length === 0
        ? {}
        : { diagnostics: proposalDiagnostics(diagnostics) }),
    },
  }) as WorkflowLinkFailure;
}

/** Execute one link through the checked repository mutation coordinator. */
export async function executeWorkflowLinkRequest(
  request: WorkflowLinkRequest,
  rootDirectory: string = request.root,
  options: WorkflowLinkExecutionOptions = {},
): Promise<WorkflowLinkResult> {
  const root = resolve(rootDirectory);
  const kind = request.input.kind;
  if (kind === "supersedes") return executeSupersedes(request, root, options);
  try {
    const data = await executeRepositoryMutation(
      root,
      async (context) => {
        if (!context.checkedSnapshot.result.ok) {
          throw new WorkflowLinkRefusal(checkedDiagnostics(context));
        }

        const markdown = requestMarkdownSpecs(
          context,
          options.artifactObserver,
        );
        const proposal = buildWorkflowLinkProposal(
          {
            discovery: markdown.discovery,
            sources: context.sourceSnapshot.contents,
          },
          {
            operation: request.input.operation,
            kind,
            source: asProposalEndpoint(request.input.source, "source", kind),
            target: asProposalEndpoint(request.input.target, "target", kind),
          },
          {
            onLayoutParse: (kind) =>
              options.artifactObserver?.onLayoutParse?.(kind),
            onSchemaDecode: (kind) =>
              options.artifactObserver?.onSchemaDecode?.(kind),
            onCandidateGraphValidation: () =>
              options.proposalObserver?.onCandidateGraphValidation?.(),
          },
          // The coordinator's final check covers repository-native artifacts. Fenced
          // Markdown Specs are outside that check, so keep their proposal graph pass.
          { validateCandidateGraph: markdown.markdownSpecs.length > 0 },
        );
        if (proposal.kind === "refused") {
          throw new WorkflowLinkRefusal(proposal.diagnostics);
        }

        const linkChange = proposal.changes[0]!;
        if (linkChange.content === null || linkChange.expected === null) {
          throw new Error(
            "Workflow link proposals must update an existing file.",
          );
        }
        const cleanupProposal = buildTombstoneCleanupProposal(
          context.checkedSnapshot.discovery,
          {
            contents: context.sourceSnapshot.contents,
            markdownSpecs: markdown.markdownSpecs,
          },
          proposal.changes,
        );
        let proposedSnapshot = context.sourceSnapshot;
        for (const change of cleanupProposal.changes) {
          if (change.content === null) {
            throw new Error(
              "Workflow link proposals must update existing files.",
            );
          }
          proposedSnapshot = await overlayRepositorySourceSnapshot(
            root,
            proposedSnapshot,
            change.path,
            change.content,
          );
        }
        return {
          changes: cleanupProposal.changes,
          validate: async () => {
            const checked = await checkProposedRepositoryWithSourceSnapshot(
              root,
              proposedSnapshot,
              context.checkedSnapshot,
              options.artifactObserver,
            );
            if (!checked.result.ok) {
              throw new WorkflowLinkRefusal(
                checked.result.diagnostics.map(
                  ({ code, filePath, line, message }) => ({
                    code,
                    filePath,
                    line,
                    message,
                  }),
                ),
              );
            }
          },
          postcondition: async (_mutationContext, transaction) => ({
            operation: request.input.operation,
            kind: request.input.kind,
            source: request.input.source,
            target: request.input.target,
            path: linkChange.path,
            written: transaction.written,
            cleanupWarnings: transaction.cleanupWarnings,
          }),
        };
      },
      options,
    );
    return checkedResult({
      version: 1,
      op: request.op,
      root,
      ...requestIdFields(request.requestId),
      ok: true,
      data,
    });
  } catch (error) {
    if (error instanceof WorkflowLinkRefusal) {
      return failedResult(
        request,
        root,
        "WRITE_REFUSED",
        error.message,
        error.diagnostics,
      );
    }
    return failedResult(
      request,
      root,
      "WRITE_FAILED",
      error instanceof Error ? error.message : String(error),
    );
  }
}

export function createWorkflowLinkApplicationService(
  options: WorkflowLinkExecutionOptions = {},
): WorkflowLinkApplicationService {
  return {
    execute: (request) =>
      executeWorkflowLinkRequest(request, request.root, options),
  };
}

export function workflowLinkDescription(
  request: Pick<WorkflowLinkRequest, "input">,
): string {
  return `${request.input.kind} link from ${endpointLabel(request.input.source)} to ${endpointLabel(request.input.target)}`;
}
