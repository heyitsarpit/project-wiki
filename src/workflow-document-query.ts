import { resolve } from "node:path";

import { Schema } from "effect";

import {
  checkRepositoryWithDiscovery,
  readCheckedRepositoryLinks,
} from "./checked-repository.js";
import type { MarkdownFrontmatter, StatusStep } from "./markdown-records.js";
import {
  documentsOf,
  type DiscoveredArtifact,
} from "./repository-discovery.js";
import type { MarkdownModel } from "./markdown-records.js";
import {
  documentAddress,
  documentItems,
  documentKinds,
  taggedItems,
  type TaggedItem,
} from "./workflow-documents.js";
import {
  linkIndex,
  linksToTarget,
  type ReportedLink,
} from "./workflow-wiki.js";
import { builtinRecordKinds } from "./workflow-link-targets.js";
import { proseDecisions } from "./workflow-links.js";
import {
  documentCommits,
  insideGitRepository,
  itemHistory,
  type DocumentCommit,
} from "./record-git-history.js";
import { slugCharacters } from "./markdown-scan.js";
import { escapeTerminalControls } from "./workflow-query-service.js";
import { cutRows, everyRow, type RowBudget } from "./workflow-output-budget.js";

/**
 * Markdown records as query results: one document with its status history, items and backlinks, or
 * one item.
 *
 * When to use: `wk show @<kind>.<name>` and `wk show @<kind>.<name>#<slug>`. The backlinks are the
 * same list `wk refs` prints; nothing here keeps its own copy.
 */

const RepositoryDiagnosticSchema = Schema.Struct({
  filePath: Schema.String,
  line: Schema.Number,
  code: Schema.String,
  message: Schema.String,
});

const BacklinkSchema = Schema.Struct({
  filePath: Schema.String,
  line: Schema.Number,
  via: Schema.String,
  target: Schema.String,
  written: Schema.String,
});

const StatusStepSchema = Schema.Struct({
  value: Schema.String,
  judge: Schema.optionalKey(Schema.String),
  date: Schema.String,
  links: Schema.Array(Schema.String),
});

const ItemSchema = Schema.Struct({
  address: Schema.String,
  slug: Schema.String,
  verb: Schema.String,
  judge: Schema.optionalKey(Schema.String),
  date: Schema.String,
  detail: Schema.optionalKey(Schema.String),
  text: Schema.String,
  filePath: Schema.String,
  line: Schema.Number,
});

const CommitSchema = Schema.Struct({
  hash: Schema.String,
  date: Schema.String,
  subject: Schema.String,
});

const ItemHistoryStepSchema = Schema.Struct({
  hash: Schema.String,
  date: Schema.String,
  tag: Schema.String,
});

const RecordSchema = Schema.Struct({
  kind: Schema.String,
  name: Schema.String,
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  filePath: Schema.String,
  status: Schema.optionalKey(StatusStepSchema),
  history: Schema.Array(StatusStepSchema),
  supersedes: Schema.optionalKey(Schema.String),
  items: Schema.Array(ItemSchema),
  backlinks: Schema.Array(BacklinkSchema),
  commits: Schema.Array(CommitSchema),
});

const ItemDetailSchema = Schema.Struct({
  ...ItemSchema.fields,
  history: Schema.Array(ItemHistoryStepSchema),
  backlinks: Schema.Array(BacklinkSchema),
});

/** `query.document`: one Markdown document or one of its items. */
export const WorkflowQueryDocumentRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.document"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({ reference: Schema.NonEmptyString }),
});
export type WorkflowQueryDocumentRequest =
  typeof WorkflowQueryDocumentRequestSchema.Type;

/**
 * `query.documents`: the documents of one kind, or every deferred item (`defer`) or question
 * (`question`) of the repository.
 */
export const WorkflowQueryDocumentsRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.documents"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    kind: Schema.NonEmptyString,
    status: Schema.optionalKey(Schema.String),
    since: Schema.optionalKey(Schema.String),
    text: Schema.optionalKey(Schema.String),
    open: Schema.optionalKey(Schema.Boolean),
  }),
});
export type WorkflowQueryDocumentsRequest =
  typeof WorkflowQueryDocumentsRequestSchema.Type;

const ListedRecordSchema = Schema.Struct({
  kind: Schema.String,
  name: Schema.String,
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  filePath: Schema.String,
  status: Schema.optionalKey(StatusStepSchema),
});

const DocumentsSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  op: Schema.Literal("query.documents"),
  ok: Schema.Literal(true),
  data: Schema.Struct({
    valid: Schema.Boolean,
    configDiagnostics: Schema.Array(RepositoryDiagnosticSchema),
    records: Schema.optionalKey(Schema.Array(ListedRecordSchema)),
    items: Schema.optionalKey(Schema.Array(ItemSchema)),
  }),
});

const DocumentsErrorSchema = Schema.Struct({
  version: Schema.Literal(1),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  op: Schema.Literal("query.documents"),
  ok: Schema.Literal(false),
  error: Schema.Struct({
    code: Schema.Literals([
      "QUERY_NOT_FOUND",
      "QUERY_FAILED",
      "MARKDOWN_STATUS_VALUE",
    ]),
    message: Schema.String,
  }),
});

const Common = {
  version: Schema.Literal(1),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  op: Schema.Literal("query.document"),
};

const SuccessSchema = Schema.Struct({
  ...Common,
  ok: Schema.Literal(true),
  data: Schema.Struct({
    valid: Schema.Boolean,
    configDiagnostics: Schema.Array(RepositoryDiagnosticSchema),
    record: Schema.optionalKey(RecordSchema),
    item: Schema.optionalKey(ItemDetailSchema),
    /** Why commits and history are missing, such as a root outside a git repository. */
    warnings: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
});

const ErrorSchema = Schema.Struct({
  ...Common,
  ok: Schema.Literal(false),
  error: Schema.Struct({
    code: Schema.Literals(["QUERY_NOT_FOUND", "QUERY_FAILED"]),
    message: Schema.String,
  }),
});

/** Results of `query.document` and `query.documents`. */
export const WorkflowQueryDocumentResultSchemas = [
  SuccessSchema,
  ErrorSchema,
  DocumentsSuccessSchema,
  DocumentsErrorSchema,
] as const;

export type WorkflowDocumentData = (typeof SuccessSchema.Type)["data"];

const notGitWarning =
  "Not a git repository: commits and item history are not shown.";

const referencePattern = new RegExp(
  `^@([A-Za-z][A-Za-z0-9-]*)\\.([A-Za-z][A-Za-z0-9-]*)(?:#([${slugCharacters}]+))?$`,
  "u",
);

/** The parts of a reference to a Markdown document or item, or undefined when it is another record. */
const recordReferencePattern = new RegExp(
  `^@(plan|epic|phase|task|spec)\\.([A-Za-z][A-Za-z0-9_-]*(?:\\.[A-Za-z0-9_-]+)?)(?:#([${slugCharacters}]+))?$`,
  "u",
);

/**
 * A Plan, Epic, phase, Task or Spec address, with the slug of one tagged item in its prose.
 *
 * Details: `name` is the rest of the address after the kind: `Road`, `Road.O1`, `Road.T1`. This is the
 * form `wk edit` takes for a status with `--into` and for a tag.
 */
export function parseRecordReference(
  reference: string,
):
  | { readonly kind: string; readonly name: string; readonly slug?: string }
  | undefined {
  const match = recordReferencePattern.exec(reference);
  if (!match) return undefined;
  return {
    kind: match[1]!,
    name: match[2]!,
    ...(match[3] === undefined ? {} : { slug: match[3] }),
  };
}

export function parseDocumentReference(
  reference: string,
):
  | { readonly kind: string; readonly name: string; readonly slug?: string }
  | undefined {
  const match = referencePattern.exec(reference);
  if (!match || builtinRecordKinds.has(match[1]!) || match[1] === "phase")
    return undefined;
  return {
    kind: match[1]!,
    name: match[2]!,
    ...(match[3] === undefined ? {} : { slug: match[3] }),
  };
}

const noteAddressPattern = /^([^@\s]+\.(?:log|task))@(\S+)$/;

/** Whether a reference is the address of a note or comment: `FILE.log@TIMESTAMP` or `FILE.task@TIMESTAMP`. */
export function isNoteAddress(reference: string): boolean {
  return noteAddressPattern.test(reference);
}

const stepJson = (step: StatusStep) => ({
  value: step.value,
  ...(step.judge === undefined ? {} : { judge: step.judge }),
  date: step.date,
  links: [...step.links],
});

/** An item as results carry it: everything but the paragraph. */
export function itemJson(item: TaggedItem) {
  const { paragraph: _paragraph, ...rest } = item;
  return rest;
}

function recordJson(
  artifact: DiscoveredArtifact<MarkdownModel>,
  frontmatter: MarkdownFrontmatter,
  items: readonly TaggedItem[],
  backlinks: readonly ReportedLink[],
  commits: readonly DocumentCommit[],
) {
  const { model, path } = artifact;
  return {
    kind: frontmatter.kind,
    name: frontmatter.name,
    ...(model.title === undefined ? {} : { title: model.title }),
    ...(frontmatter.description === undefined
      ? {}
      : { description: frontmatter.description.text }),
    filePath: path,
    ...(frontmatter.status === undefined
      ? {}
      : { status: stepJson(frontmatter.status) }),
    history: frontmatter.history.map(stepJson),
    ...(frontmatter.supersedes === undefined
      ? {}
      : { supersedes: frontmatter.supersedes.target }),
    items: items.map(itemJson),
    backlinks: [...backlinks],
    commits: [...commits],
  };
}

function failure(
  request: WorkflowQueryDocumentRequest,
  root: string,
  code: "QUERY_NOT_FOUND" | "QUERY_FAILED",
  message: string,
) {
  return {
    version: 1 as const,
    op: "query.document" as const,
    root,
    ...(request.requestId === undefined
      ? {}
      : { requestId: request.requestId }),
    ok: false as const,
    error: { code, message },
  };
}

/**
 * One note or comment by its address, as an item: the tag it carries, or the `Decision (judge, date):`
 * lead-in it opens with; anything else at that address is `QUERY_NOT_FOUND`.
 */
async function executeNoteQuery(
  request: WorkflowQueryDocumentRequest,
  root: string,
) {
  const address = request.input.reference;
  const checked = await checkRepositoryWithDiscovery(root);
  const tagged = taggedItems(checked.discovery).find(
    (entry) => entry.address === address,
  );
  const [, filePath = "", timestamp = ""] =
    noteAddressPattern.exec(address) ?? [];
  const leadIn = proseDecisions(checked.discovery).find(
    (entry) => entry.filePath === filePath && entry.timestamp === timestamp,
  );
  const found: TaggedItem | undefined =
    tagged ??
    (leadIn && {
      address,
      slug: timestamp,
      verb: "decided",
      judge: leadIn.judge,
      date: leadIn.date,
      text: leadIn.text,
      paragraph: leadIn.paragraph,
      filePath,
      line: leadIn.line,
    });
  if (!found)
    return failure(
      request,
      root,
      "QUERY_NOT_FOUND",
      `No tagged note or comment at ${address}.`,
    );
  const index = linkIndex(checked);
  return {
    version: 1 as const,
    op: "query.document" as const,
    root,
    ...(request.requestId === undefined
      ? {}
      : { requestId: request.requestId }),
    ok: true as const,
    data: {
      valid: index.valid,
      configDiagnostics: index.configDiagnostics,
      item: {
        ...itemJson(found),
        history: [],
        backlinks: linksToTarget(index, address),
      },
    },
  };
}

/**
 * Run `query.document`.
 *
 * Details: one full check builds the link index; the report runs even when the check fails. A
 * reference that names no document, or no item of it, is `QUERY_NOT_FOUND`.
 */
export async function executeWorkflowQueryDocument(
  request: WorkflowQueryDocumentRequest,
) {
  const root = resolve(request.root);
  try {
    if (isNoteAddress(request.input.reference))
      return await executeNoteQuery(request, root);
    const parts = parseDocumentReference(request.input.reference);
    if (!parts)
      return failure(
        request,
        root,
        "QUERY_NOT_FOUND",
        `${request.input.reference} is not a Markdown document reference such as @proposal.rules.`,
      );
    const checked = await checkRepositoryWithDiscovery(root);
    const artifact = documentsOf(checked.discovery).find(
      ({ model }) =>
        model.frontmatter?.kind === parts.kind &&
        model.frontmatter.name === parts.name,
    );
    const frontmatter = artifact?.model.frontmatter;
    if (!artifact || !frontmatter)
      return failure(
        request,
        root,
        "QUERY_NOT_FOUND",
        `No document @${parts.kind}.${parts.name} is declared.`,
      );
    const index = linkIndex(checked);
    const address = documentAddress(artifact);
    const items = documentItems({
      ...checked.discovery,
      documents: [artifact],
    });
    const common = {
      version: 1 as const,
      op: "query.document" as const,
      root,
      ...(request.requestId === undefined
        ? {}
        : { requestId: request.requestId }),
      ok: true as const,
    };
    if (parts.slug === undefined) {
      const commits = await documentCommits(root, address);
      const inGit = commits !== undefined || (await insideGitRepository(root));
      return {
        ...common,
        data: {
          valid: index.valid,
          configDiagnostics: index.configDiagnostics,
          ...(inGit ? {} : { warnings: [notGitWarning] }),
          record: recordJson(
            artifact,
            frontmatter,
            items,
            linksToTarget(index, address),
            commits ?? [],
          ),
        },
      };
    }
    const item = items.find(({ slug }) => slug === parts.slug);
    if (!item)
      return failure(
        request,
        root,
        "QUERY_NOT_FOUND",
        `No item #${parts.slug} in ${address}.`,
      );
    const history = await itemHistory(root, artifact.path, item.slug);
    const inGit = history !== undefined || (await insideGitRepository(root));
    return {
      ...common,
      data: {
        valid: index.valid,
        configDiagnostics: index.configDiagnostics,
        ...(inGit ? {} : { warnings: [notGitWarning] }),
        item: {
          ...itemJson(item),
          history: history ?? [],
          backlinks: linksToTarget(index, item.address),
        },
      },
    };
  } catch (error) {
    return failure(
      request,
      root,
      "QUERY_FAILED",
      error instanceof Error ? error.message : String(error),
    );
  }
}

/** The `kind` words of `wk list` that name items across the repository, not a document kind. */
export const listedItemKinds = ["defer", "question"] as const;

const includesText = (value: string | undefined, text: string): boolean =>
  value?.toLowerCase().includes(text.toLowerCase()) ?? false;

/**
 * Run `query.documents`.
 *
 * Details: a document kind lists its documents, filtered by current status, by the date of that
 * status (`since`, inclusive) and by text in the name or title. `defer` lists items whose tag is
 * `deferred`; `question` lists `open` and `answered` ones, only `open` with `open: true`; their
 * `text` filter reads the item's address, text and detail. A kind the project does not declare is
 * `QUERY_NOT_FOUND`; a `status` the kind does not list is `MARKDOWN_STATUS_VALUE`.
 */
export async function executeWorkflowQueryDocuments(
  request: WorkflowQueryDocumentsRequest,
) {
  const root = resolve(request.root);
  const common = {
    version: 1 as const,
    op: "query.documents" as const,
    root,
    ...(request.requestId === undefined
      ? {}
      : { requestId: request.requestId }),
  };
  const fail = (
    code: "QUERY_NOT_FOUND" | "QUERY_FAILED" | "MARKDOWN_STATUS_VALUE",
    message: string,
  ) => ({
    ...common,
    ok: false as const,
    error: { code, message },
  });
  try {
    const { kind, status, since, text, open } = request.input;
    const checked = await checkRepositoryWithDiscovery(root);
    const index = linkIndex(checked);
    const base = {
      valid: index.valid,
      configDiagnostics: index.configDiagnostics,
    };
    if ((listedItemKinds as readonly string[]).includes(kind)) {
      const verbs: readonly string[] =
        kind === "defer"
          ? ["deferred"]
          : open === true
            ? ["open"]
            : ["open", "answered"];
      const items = taggedItems(checked.discovery)
        .filter(
          (item) =>
            verbs.includes(item.verb) &&
            (since === undefined || item.date >= since) &&
            (text === undefined ||
              includesText(item.text, text) ||
              includesText(item.detail, text) ||
              includesText(item.address, text)),
        )
        .map(itemJson);
      return { ...common, ok: true as const, data: { ...base, items } };
    }
    const config = readCheckedRepositoryLinks(checked)?.config ?? {};
    if (!documentKinds(config).has(kind))
      return fail(
        "QUERY_NOT_FOUND",
        `Kind ${kind} is not declared; declared kinds: ${[...documentKinds(config).keys()].join(", ")}, plus defer and question.`,
      );
    const allowed = documentKinds(config).get(kind);
    if (status !== undefined && !allowed?.includes(status))
      return fail(
        "MARKDOWN_STATUS_VALUE",
        allowed === undefined
          ? `Kind ${kind} has no status list, so --status ${status} matches nothing.`
          : `Status ${status} is not a ${kind} status: ${allowed.join(", ")}.`,
      );
    const records = documentsOf(checked.discovery).flatMap((artifact) => {
      const { frontmatter, title } = artifact.model;
      if (frontmatter?.kind !== kind) return [];
      const current = frontmatter.status;
      if (status !== undefined && current?.value !== status) return [];
      if (
        since !== undefined &&
        (current === undefined || current.date < since)
      )
        return [];
      if (
        text !== undefined &&
        !includesText(frontmatter.name, text) &&
        !includesText(title, text)
      )
        return [];
      return [
        {
          kind,
          name: frontmatter.name,
          ...(title === undefined ? {} : { title }),
          ...(frontmatter.description === undefined
            ? {}
            : { description: frontmatter.description.text }),
          filePath: artifact.path,
          ...(current === undefined ? {} : { status: stepJson(current) }),
        },
      ];
    });
    return { ...common, ok: true as const, data: { ...base, records } };
  } catch (error) {
    return fail(
      "QUERY_FAILED",
      error instanceof Error ? error.message : String(error),
    );
  }
}

const clean = escapeTerminalControls;

/** Text that may span lines: each line is cleaned, the line breaks stay. */
const cleanLines = (text: string): string =>
  text.split("\n").map(clean).join("\n");

function linkedFrom(backlinks: readonly ReportedLink[]): string[] {
  return backlinks.length === 0
    ? ["linked from: nothing"]
    : [
        "linked from:",
        ...backlinks.map(
          ({ filePath, line, via, written }) =>
            `  ${clean(`${filePath}:${line} ${via} ${written}`)}`,
        ),
      ];
}

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}

/** One item as a row: address, verb, judge, date, its detail (a recommendation or an answer), its first line. */
export function itemRow(entry: {
  readonly address: string;
  readonly verb: string;
  readonly judge?: string | undefined;
  readonly date: string;
  readonly detail?: string | undefined;
  readonly text: string;
}): string {
  return `${entry.address}  ${entry.verb}  ${entry.judge ?? "-"}  ${entry.date}${entry.detail === undefined ? "" : `  ${entry.detail}`}  ${firstLine(entry.text)}`;
}

/** The tag of an item as written: `[decided: user 2026-11-20; detail]`. */
function tagOf(item: {
  readonly verb: string;
  readonly judge?: string | undefined;
  readonly date: string;
  readonly detail?: string | undefined;
}): string {
  return `[${item.verb}: ${item.judge === undefined ? "" : `${item.judge} `}${item.date}${item.detail === undefined ? "" : `; ${item.detail}`}]`;
}

/**
 * The human text of `wk show` for a document or an item.
 *
 * Details: a document prints its kind, name, title and current status, then one timeline, oldest
 * first, of its status steps and the commits that name it (a step before a commit of the same day),
 * and the documents linking to it; `items` prints one row per tagged item instead. An item prints
 * its tag, text, `file:line`, its history across commits and its backlinks.
 */
export function renderDocumentHuman(
  data: WorkflowDocumentData,
  options: { readonly items: boolean; readonly budget?: RowBudget },
): string {
  const { record, item } = data;
  const lines: string[] = [];
  if (record) {
    const state = record.status ? ` (${record.status.value})` : "";
    lines.push(
      clean(
        `${record.kind} ${record.name}${record.description === undefined && record.title === undefined ? "" : `: ${record.description ?? record.title}`}${state}`,
      ),
      clean(record.filePath),
    );
    if (options.items) {
      lines.push(
        ...cutRows(
          record.items.map((entry) => clean(itemRow(entry))),
          options.budget ?? everyRow,
        ),
      );
      if (record.items.length === 0) lines.push("no tagged items");
    } else {
      // Steps are written newest first, so of one date the step lower in the file is the older.
      const timeline = [
        ...[...(record.status ? [record.status] : []), ...record.history].map(
          (step, position) => ({
            date: step.date,
            order: 0,
            position: -position,
            text: `${step.value}${step.judge === undefined ? "" : ` (${step.judge})`}${step.links.length ? ` ${step.links.join(" ")}` : ""}`,
          }),
        ),
        ...record.commits.map((commit) => ({
          date: commit.date,
          order: 1,
          position: 0,
          text: `commit ${commit.hash} ${commit.subject}`,
        })),
      ].sort(
        (left, right) =>
          left.date.localeCompare(right.date) ||
          left.order - right.order ||
          left.position - right.position,
      );
      for (const entry of timeline)
        lines.push(clean(`${entry.date}  ${entry.text}`));
      if (record.supersedes)
        lines.push(clean(`supersedes ${record.supersedes}`));
      lines.push(...linkedFrom(record.backlinks));
    }
  } else if (item) {
    lines.push(
      clean(`${item.address}  ${item.filePath}:${item.line}`),
      cleanLines(`${tagOf(item)}  ${item.text}`),
      ...(item.history.length === 0
        ? []
        : [
            "history",
            ...item.history.map((step) =>
              clean(
                `  ${step.date}  ${step.hash}  ${step.tag === "" ? "(tag removed)" : step.tag}`,
              ),
            ),
          ]),
      ...linkedFrom(item.backlinks),
    );
  }
  return `${lines.join("\n")}\n`;
}

/**
 * The human text of `wk list` for a document kind, `defer` or `question`: one line per document or
 * item, then the total.
 */
export function renderDocumentListHuman(
  data: {
    readonly records?: readonly {
      readonly kind: string;
      readonly name: string;
      readonly title?: string | undefined;
      readonly description?: string | undefined;
      readonly filePath: string;
      readonly status?:
        | { readonly value: string; readonly date: string }
        | undefined;
    }[];
    readonly items?: readonly {
      readonly address: string;
      readonly verb: string;
      readonly judge?: string | undefined;
      readonly date: string;
      readonly detail?: string | undefined;
      readonly text: string;
      readonly filePath: string;
      readonly line: number;
    }[];
  },
  budget: RowBudget = everyRow,
): string {
  const rows = [
    ...(data.records ?? []).map(
      ({ kind, name, title, description, status, filePath }) =>
      clean(
        `@${kind}.${name}${status ? ` [${status.value} ${status.date}]` : ""}${(description ?? title) === undefined ? "" : ` ${description ?? title}`} (${filePath})`,
      ),
    ),
    ...(data.items ?? []).map((entry) =>
      clean(`${itemRow(entry)}  (${entry.filePath}:${entry.line})`),
    ),
  ];
  const total = rows.length;
  return `${[...cutRows(rows, budget), `${total} ${total === 1 ? "result" : "results"}`].join("\n")}\n`;
}
