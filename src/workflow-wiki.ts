import { resolve } from "node:path";

import { Schema } from "effect";

import {
  checkRepositoryOnce,
  checkRepositoryWithDiscovery,
  readCheckedRepositoryLinks,
  type CheckedRepositorySnapshot,
} from "./checked-repository.js";
import { compareRepositoryText } from "./repository-order.js";
import {
  documentsOf,
  type RepositoryDiscovery,
} from "./repository-discovery.js";
import { getTaskReadinessSummaries } from "./repository-graph.js";
import { epicNotes } from "./workflow-epic-log.js";
import { buildAgenda, type Agenda } from "./workflow-agenda.js";
import { taggedItems, writesLink } from "./workflow-documents.js";
import {
  danglingRecordLinks,
  declaredObjects,
  orphanObjects,
  proseDecisions,
  type WorkflowLink,
} from "./workflow-links.js";

const RepositoryDiagnosticSchema = Schema.Struct({
  filePath: Schema.String,
  line: Schema.Number,
  code: Schema.String,
  message: Schema.String,
});

const ReportedLinkSchema = Schema.Struct({
  filePath: Schema.String,
  line: Schema.Number,
  via: Schema.String,
  target: Schema.String,
  written: Schema.String,
});
/** One link as reported: where it is written, how, and what it targets. */
export type ReportedLink = typeof ReportedLinkSchema.Type;

const DeclaredObjectSchema = Schema.Struct({
  id: Schema.String,
  filePath: Schema.String,
  line: Schema.Number,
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

const StatusStepSchema = Schema.Struct({
  value: Schema.String,
  judge: Schema.optionalKey(Schema.String),
  date: Schema.String,
  links: Schema.Array(Schema.String),
});

const DecisionSchema = Schema.Struct({
  address: Schema.String,
  verb: Schema.String,
  judge: Schema.String,
  filePath: Schema.String,
  line: Schema.Number,
  date: Schema.String,
  text: Schema.String,
  paragraph: Schema.String,
});
/** One recorded decision: a `decided` tag or the older `Decision (judge, date):` lead-in. */
export type WorkflowDecision = typeof DecisionSchema.Type;

const WikiErrorSchema = Schema.Struct({
  code: Schema.Literals(["QUERY_NOT_FOUND", "QUERY_FAILED"]),
  message: Schema.String,
});

/** `query.links`: links to a target, dangling links, or orphans. */
export const WorkflowQueryLinksRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.links"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    mode: Schema.Literals(["links", "dangling", "orphans"]),
    target: Schema.optionalKey(Schema.String),
  }),
});
export type WorkflowQueryLinksRequest =
  typeof WorkflowQueryLinksRequestSchema.Type;

/**
 * `query.status`: the derived home view; with `decisions`, the decision listing too, filtered by who
 * made the decision (`agent` by default) and the date it was made.
 */
export const WorkflowQueryStatusRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.status"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({
    decisions: Schema.optionalKey(
      Schema.Struct({
        by: Schema.optionalKey(Schema.Literals(["user", "agent", "all"])),
        since: Schema.optionalKey(Schema.String),
        about: Schema.optionalKey(Schema.String),
      }),
    ),
    agenda: Schema.optionalKey(Schema.Struct({ since: Schema.String })),
  }),
});
export type WorkflowQueryStatusRequest =
  typeof WorkflowQueryStatusRequestSchema.Type;

const WikiCommon = {
  version: Schema.Literal(1),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
};

const WorkflowQueryLinksSuccessSchema = Schema.Struct({
  ...WikiCommon,
  op: Schema.Literal("query.links"),
  ok: Schema.Literal(true),
  data: Schema.Struct({
    valid: Schema.Boolean,
    configDiagnostics: Schema.Array(RepositoryDiagnosticSchema),
    target: Schema.optionalKey(Schema.String),
    links: Schema.optionalKey(Schema.Array(ReportedLinkSchema)),
    orphans: Schema.optionalKey(Schema.Array(DeclaredObjectSchema)),
  }),
});

const AgendaSchema = Schema.Struct({
  since: Schema.String,
  records: Schema.Array(
    Schema.Struct({
      address: Schema.String,
      title: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
      filePath: Schema.String,
      proposed: Schema.optionalKey(
        Schema.Struct({ value: Schema.String, date: Schema.String }),
      ),
      open: Schema.Array(
        Schema.Struct({
          address: Schema.String,
          date: Schema.String,
          text: Schema.String,
          description: Schema.String,
          recommendation: Schema.optionalKey(Schema.String),
          filePath: Schema.String,
          line: Schema.Number,
        }),
      ),
      decisions: Schema.Array(
        Schema.Struct({
          address: Schema.String,
          judge: Schema.String,
          date: Schema.String,
          text: Schema.String,
          description: Schema.String,
          filePath: Schema.String,
          line: Schema.Number,
        }),
      ),
    }),
  ),
});

const WorkflowStatusDataSchema = Schema.Struct({
  valid: Schema.Boolean,
  diagnostics: Schema.Number,
  configDiagnostics: Schema.Array(RepositoryDiagnosticSchema),
  warnings: Schema.Array(RepositoryDiagnosticSchema),
  epics: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      status: Schema.String,
      loop: Schema.optionalKey(Schema.String),
      inProgress: Schema.Array(
        Schema.Struct({ id: Schema.String, title: Schema.String }),
      ),
      lastNotes: Schema.Array(
        Schema.Struct({ timestamp: Schema.String, text: Schema.String }),
      ),
    }),
  ),
  agentDecisions: Schema.Array(DecisionSchema),
  decisions: Schema.optionalKey(Schema.Array(DecisionSchema)),
  agenda: Schema.optionalKey(AgendaSchema),
  openQuestions: Schema.Array(ItemSchema),
  acceptedNotMerged: Schema.Array(
    Schema.Struct({
      kind: Schema.String,
      name: Schema.String,
      filePath: Schema.String,
      status: StatusStepSchema,
    }),
  ),
  ready: Schema.Array(
    Schema.Struct({ id: Schema.String, title: Schema.String }),
  ),
  dangling: Schema.Number,
  orphans: Schema.Number,
});
/** The derived home view of `wk status`. */
export type WorkflowStatus = typeof WorkflowStatusDataSchema.Type;

const WorkflowQueryStatusSuccessSchema = Schema.Struct({
  ...WikiCommon,
  op: Schema.Literal("query.status"),
  ok: Schema.Literal(true),
  data: WorkflowStatusDataSchema,
});

const WorkflowQueryLinksErrorSchema = Schema.Struct({
  ...WikiCommon,
  op: Schema.Literal("query.links"),
  ok: Schema.Literal(false),
  error: WikiErrorSchema,
});

const WorkflowQueryStatusErrorSchema = Schema.Struct({
  ...WikiCommon,
  op: Schema.Literal("query.status"),
  ok: Schema.Literal(false),
  error: WikiErrorSchema,
});

/** Results of `query.links` and `query.status`. */
export const WorkflowQueryWikiResultSchemas = [
  WorkflowQueryLinksSuccessSchema,
  WorkflowQueryLinksErrorSchema,
  WorkflowQueryStatusSuccessSchema,
  WorkflowQueryStatusErrorSchema,
] as const;

/** The link index of one full check: every link, the dangling ones, and what is declared. */
export interface LinkIndex {
  readonly valid: boolean;
  readonly links: readonly WorkflowLink[];
  readonly dangling: readonly WorkflowLink[];
  readonly declared: ReturnType<typeof declaredObjects>;
  readonly containers: ReadonlySet<string>;
  /** The ids of Markdown documents: a link to one of their items is a link to them too. */
  readonly documents: ReadonlySet<string>;
  readonly configDiagnostics: readonly {
    readonly filePath: string;
    readonly line: number;
    readonly code: string;
    readonly message: string;
  }[];
}

export function linkIndex(checked: CheckedRepositorySnapshot): LinkIndex {
  const resolved = readCheckedRepositoryLinks(checked);
  if (!resolved) throw new Error("A full check did not record its link index.");
  const links = [...resolved.records, ...resolved.targets.appliesLinks];
  const declared = declaredObjects(checked.discovery);
  return {
    valid: checked.result.ok,
    links,
    dangling: [
      ...danglingRecordLinks(links, declared),
      ...resolved.targets.dangling,
    ],
    declared,
    containers: new Set(
      checked.discovery.phases.map(({ model }) => `@epic.${model.epicId}`),
    ),
    documents: new Set(
      documentsOf(checked.discovery).flatMap(({ model }) =>
        model.frontmatter
          ? [`@${model.frontmatter.kind}.${model.frontmatter.name}`]
          : [],
      ),
    ),
    configDiagnostics: resolved.configDiagnostics,
  };
}

export function reported(link: WorkflowLink): ReportedLink {
  return {
    filePath: link.filePath,
    line: link.line,
    via: link.via,
    target: link.target,
    written: link.written,
  };
}

/** One entry per (file, line, how, target), sorted by file then line. */
export function uniqueSortedLinks(
  links: readonly ReportedLink[],
): ReportedLink[] {
  const seen = new Set<string>();
  return links
    .filter((link) => {
      const key = `${link.filePath}\u0000${link.line}\u0000${link.via}\u0000${link.target}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(
      (left, right) =>
        compareRepositoryText(left.filePath, right.filePath) ||
        left.line - right.line ||
        compareRepositoryText(left.via, right.via) ||
        compareRepositoryText(left.target, right.target),
    );
}

/**
 * The objects whose incoming links `refs` merges for a phase or an Epic: a
 * phase is its Tasks, an Epic is itself and every Task of its phases.
 */
function taskGroup(
  discovery: RepositoryDiscovery,
  target: string,
): string[] | undefined {
  const phase = /^@phase\.([A-Za-z][A-Za-z0-9_-]*)\.(P\d+\w*)$/.exec(target);
  if (phase) {
    const found = discovery.phases.find(
      ({ model }) => model.epicId === phase[1] && model.id === phase[2],
    );
    return found?.model.tasks.map((task) => `@task.${phase[1]}.${task.id}`);
  }
  const epic = /^@epic\.([A-Za-z][A-Za-z0-9_-]*)$/.exec(target);
  if (!epic || !discovery.epics.some(({ model }) => model.id === epic[1]))
    return undefined;
  return [
    target,
    ...discovery.phases
      .filter(({ model }) => model.epicId === epic[1])
      .flatMap(({ model }) =>
        model.tasks.map((task) => `@task.${epic[1]}.${task.id}`),
      ),
  ];
}

/**
 * Every link to a target, as `wk refs` and the backlinks of `wk show` report them.
 *
 * Details: a code or skill target without `#` also matches links into that file or skill, and a
 * Markdown document also matches links to its items.
 */
export function linksToTarget(
  index: LinkIndex,
  target: string,
): ReportedLink[] {
  const whole =
    /^(?:code|skill):[^#:]+$/.test(target) || index.documents.has(target);
  return uniqueSortedLinks(
    index.links
      .filter(
        (link) =>
          link.target === target ||
          (whole &&
            (link.target.startsWith(`${target}#`) ||
              link.target.startsWith(`${target}:`))),
      )
      .map(reported),
  );
}

function failure(
  request: {
    readonly op: "query.links" | "query.status";
    readonly requestId?: string;
  },
  root: string,
  code: "QUERY_NOT_FOUND" | "QUERY_FAILED",
  message: string,
) {
  return {
    version: 1 as const,
    op: request.op,
    root,
    ...(request.requestId === undefined
      ? {}
      : { requestId: request.requestId }),
    ok: false as const,
    error: { code, message },
  };
}

/**
 * Run `query.links`: what links to a target, the dangling links, or the
 * objects nothing links to.
 *
 * Details: one full check builds the link index; the report runs even when
 * the check fails, because listing what is broken is its purpose (`valid`
 * says whether it passed). A record id that names no object is
 * `QUERY_NOT_FOUND`. A code or skill target without `#` also matches links
 * into that file or skill.
 */
export async function executeWorkflowQueryLinks(
  request: WorkflowQueryLinksRequest,
) {
  const root = resolve(request.root);
  try {
    const checked = await checkRepositoryWithDiscovery(root);
    const index = linkIndex(checked);
    const common = {
      version: 1 as const,
      op: "query.links" as const,
      root,
      ...(request.requestId === undefined
        ? {}
        : { requestId: request.requestId }),
      ok: true as const,
    };
    const base = {
      valid: index.valid,
      configDiagnostics: index.configDiagnostics,
    };
    if (request.input.mode === "orphans")
      return {
        ...common,
        data: {
          ...base,
          orphans: orphanObjects(index.links, index.declared, index.containers),
        },
      };
    if (request.input.mode === "dangling")
      return {
        ...common,
        data: {
          ...base,
          links: uniqueSortedLinks(index.dangling.map(reported)),
        },
      };
    const target = request.input.target ?? "";
    const group = taskGroup(checked.discovery, target);
    if (group)
      return {
        ...common,
        data: {
          ...base,
          target,
          links: uniqueSortedLinks(
            group.flatMap((member) => linksToTarget(index, member)),
          ),
        },
      };
    if (/^@phase\./.test(target))
      return failure(
        request,
        root,
        "QUERY_NOT_FOUND",
        `No phase ${target} is declared; use a full id such as @phase.EPIC.P1.`,
      );
    if (/^@/.test(target) && !index.declared.has(target))
      return failure(
        request,
        root,
        "QUERY_NOT_FOUND",
        `No object ${target} is declared; use a full id such as @plan.ID.O1, @task.EPIC.T1 or @spec.ID.R1.`,
      );
    if (!/^(?:@|code:|skill:)/.test(target))
      return failure(
        request,
        root,
        "QUERY_NOT_FOUND",
        `${target} is not an id, code:PATH or skill:NAME.`,
      );
    return {
      ...common,
      data: { ...base, target, links: linksToTarget(index, target) },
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

const isAgent = ({ judge }: WorkflowDecision) => /^agent\b/.test(judge);

/**
 * Every recorded decision: `decided` tags in documents, notes and comments, and the older
 * `Decision (user|agent, date):` lead-in, in file and line order.
 */
function recordedDecisions(discovery: RepositoryDiscovery): WorkflowDecision[] {
  const leadIns = proseDecisions(discovery).map(
    ({ filePath, line, judge, date, timestamp, text, paragraph }) => ({
      address:
        timestamp === undefined
          ? `${filePath}:${line}`
          : `${filePath}@${timestamp}`,
      verb: "decided",
      judge,
      filePath,
      line,
      date,
      text,
      paragraph,
    }),
  );
  const tagged = taggedItems(discovery).flatMap((item) =>
    item.verb === "decided" && item.judge !== undefined
      ? [
          {
            address: item.address,
            verb: item.verb,
            judge: item.judge,
            filePath: item.filePath,
            line: item.line,
            date: item.date,
            text: item.text,
            paragraph: item.paragraph,
          },
        ]
      : [],
  );
  return [...leadIns, ...tagged].sort(
    (left, right) =>
      compareRepositoryText(left.filePath, right.filePath) ||
      left.line - right.line,
  );
}

function decisionsBy(
  decisions: readonly WorkflowDecision[],
  by: "user" | "agent" | "all",
  since: string | undefined,
  about: string | undefined,
): WorkflowDecision[] {
  return decisions.filter(
    (decision) =>
      (by === "all" || (by === "agent") === isAgent(decision)) &&
      (since === undefined || decision.date >= since) &&
      (about === undefined || writesLink(decision.paragraph, about)),
  );
}

/**
 * Run `query.status`: each Epic with its loop and last three notes, the
 * decisions agents made, the ready queue (when the repository
 * checks clean), and counts of dangling links and orphans. Nothing is stored.
 */
export async function executeWorkflowQueryStatus(
  request: WorkflowQueryStatusRequest,
) {
  const root = resolve(request.root);
  try {
    const checked = await checkRepositoryOnce(root);
    const index = linkIndex(checked);
    const { discovery } = checked;
    const allDecisions = recordedDecisions(discovery);
    const data: WorkflowStatus = {
      valid: index.valid,
      diagnostics: checked.result.diagnostics.length,
      configDiagnostics: index.configDiagnostics,
      warnings: readCheckedRepositoryLinks(checked)?.warnings ?? [],
      epics: discovery.epics.map(({ model }) => ({
        id: model.id,
        title: model.title,
        status: model.status,
        ...(model.skill === undefined ? {} : { loop: model.skill }),
        inProgress: discovery.phases
          .filter((phase) => phase.model.epicId === model.id)
          .flatMap((phase) => phase.model.tasks)
          .filter((task) => task.status === "in_progress")
          .map((task) => ({
            id: `@task.${model.id}.${task.id}`,
            title: task.title,
          })),
        lastNotes: epicNotes(discovery, model.id)
          .slice(-3)
          .map(({ timestamp, text }) => ({
            timestamp,
            text: text.split("\n")[0] ?? "",
          })),
      })),
      agentDecisions: allDecisions.filter(isAgent),
      ...(request.input.decisions === undefined
        ? {}
        : {
            decisions: decisionsBy(
              allDecisions,
              request.input.decisions.by ?? "agent",
              request.input.decisions.since,
              request.input.decisions.about,
            ),
          }),
      ...(request.input.agenda === undefined
        ? {}
        : {
            agenda: buildAgenda(
              discovery,
              allDecisions,
              request.input.agenda.since,
            ) satisfies Agenda,
          }),
      openQuestions: taggedItems(discovery)
        .filter(({ verb }) => verb === "open")
        .map(({ paragraph: _paragraph, ...item }) => item),
      acceptedNotMerged: documentsOf(discovery).flatMap(({ path, model }) => {
        const { frontmatter } = model;
        const status = frontmatter?.status;
        return frontmatter?.kind === "proposal" &&
          status !== undefined &&
          (status.value === "accepted" || status.value === "partial")
          ? [
              {
                kind: frontmatter.kind,
                name: frontmatter.name,
                filePath: path,
                status: {
                  value: status.value,
                  ...(status.judge === undefined
                    ? {}
                    : { judge: status.judge }),
                  date: status.date,
                  links: [...status.links],
                },
              },
            ]
          : [];
      }),
      ready: checked.result.ok
        ? getTaskReadinessSummaries(checked)
            .filter(({ ready }) => ready)
            .map(({ epicId, task }) => ({
              id: `@task.${epicId}.${task.id}`,
              title: task.title,
            }))
        : [],
      dangling: index.dangling.length,
      orphans: orphanObjects(index.links, index.declared, index.containers)
        .length,
    };
    return {
      version: 1 as const,
      op: "query.status" as const,
      root,
      ...(request.requestId === undefined
        ? {}
        : { requestId: request.requestId }),
      ok: true as const,
      data,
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
