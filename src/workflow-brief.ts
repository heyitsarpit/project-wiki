import { resolve } from "node:path";

import { Schema } from "effect";

import { checkRepositoryWithDiscovery } from "./checked-repository.js";
import {
  documentsOf,
  type RepositoryDiscovery,
} from "./repository-discovery.js";
import {
  documentAddress,
  firstLinkLine,
  taggedItems,
  writesLink,
} from "./workflow-documents.js";
import type { ReferenceContext } from "./spec-references.js";
import { phaseIdPattern, taskReferencePattern } from "./workflow-artifacts.js";
import { cmd } from "./workflow-cli/program.js";
import { epicNotes } from "./workflow-epic-log.js";
import {
  excerpt,
  firstSentence,
  itemTitle,
  oneLine,
  recordOf,
  sourceOf,
} from "./workflow-item-text.js";
import {
  declaredObjects,
  proseLinksIn,
  workflowLinks,
  type WorkflowLink,
} from "./workflow-links.js";
import {
  WorkflowPhaseProjectionSchema,
  WorkflowTaskProjectionFields,
} from "./workflow-projections.js";
import {
  compareNaturalId,
  escapeTerminalControls,
  humanPhaseCardLines,
  humanTaskLines,
  projectPhase,
  projectTask,
} from "./workflow-query-service.js";

/** `query.brief`: everything a lead needs for one Task. */
export const WorkflowQueryBriefRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("query.brief"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
  input: Schema.Struct({ reference: Schema.String }),
});
export type WorkflowQueryBriefRequest =
  typeof WorkflowQueryBriefRequestSchema.Type;

const BriefItemSchema = Schema.Struct({
  id: Schema.String,
  via: Schema.Literals(["derives_from", "satisfies", "prose", "spec-trace"]),
  filePath: Schema.String,
  line: Schema.Number,
  title: Schema.String,
});

const BriefMissingSchema = Schema.Struct({
  id: Schema.String,
  via: Schema.String,
  filePath: Schema.String,
  line: Schema.Number,
});

const BriefConstraintSchema = Schema.Struct({
  filePath: Schema.String,
  line: Schema.Number,
  text: Schema.String,
  scope: Schema.optionalKey(Schema.String),
});

const BriefNoteSchema = Schema.Struct({
  timestamp: Schema.String,
  filePath: Schema.String,
  line: Schema.Number,
  text: Schema.String,
});

const BriefDocumentSchema = Schema.Struct({
  address: Schema.String,
  title: Schema.optionalKey(Schema.String),
  /** The document's current status, when its kind has one. */
  status: Schema.optionalKey(
    Schema.Struct({ value: Schema.String, date: Schema.String }),
  ),
  filePath: Schema.String,
  line: Schema.Number,
});

const BriefTaggedSchema = Schema.Struct({
  address: Schema.String,
  verb: Schema.String,
  judge: Schema.optionalKey(Schema.String),
  date: Schema.String,
  detail: Schema.optionalKey(Schema.String),
  text: Schema.String,
  filePath: Schema.String,
  line: Schema.Number,
});

const WorkflowBriefDataSchema = Schema.Struct({
  valid: Schema.Boolean,
  task: Schema.Struct({
    ...WorkflowTaskProjectionFields,
    line: Schema.Number,
  }),
  phase: Schema.Struct({
    ...WorkflowPhaseProjectionSchema.fields,
    filePath: Schema.String,
    line: Schema.Number,
  }),
  specs: Schema.Array(BriefItemSchema),
  constraints: Schema.Array(BriefConstraintSchema),
  notes: Schema.Array(BriefNoteSchema),
  missing: Schema.Array(BriefMissingSchema),
  /** Markdown documents that link the Task; left out when there are none. */
  documents: Schema.optionalKey(Schema.Array(BriefDocumentSchema)),
  /** Decisions whose paragraph links the Task; left out when there are none. */
  decisions: Schema.optionalKey(Schema.Array(BriefTaggedSchema)),
  /** Open questions whose paragraph links the Task; left out when there are none. */
  questions: Schema.optionalKey(Schema.Array(BriefTaggedSchema)),
});
/** The brief for one Task, section by section. */
export type WorkflowBrief = typeof WorkflowBriefDataSchema.Type;

const BriefCommon = {
  version: Schema.Literal(1),
  op: Schema.Literal("query.brief"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
};

/** Results of `query.brief`. */
export const WorkflowQueryBriefResultSchemas = [
  Schema.Struct({
    ...BriefCommon,
    ok: Schema.Literal(true),
    data: WorkflowBriefDataSchema,
  }),
  Schema.Struct({
    ...BriefCommon,
    ok: Schema.Literal(false),
    error: Schema.Struct({
      code: Schema.Literals(["QUERY_NOT_FOUND", "QUERY_FAILED"]),
      message: Schema.String,
    }),
  }),
] as const;

/** A `## Constraints` bullet of an Epic description and what it says of its scope. */
export interface ConstraintScope {
  /** Each scoped parenthesis's scope (the text after its last `;`), joined by `; `. */
  readonly scope?: string;
  /** Whether a scope covers the phase; true when a scope cannot be read. */
  readonly covers: boolean;
}

/** The text inside each outermost parenthesis, in order. */
function parentheses(text: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "(") {
      if (depth === 0) start = index + 1;
      depth += 1;
    } else if (text[index] === ")" && depth > 0) {
      depth -= 1;
      if (depth === 0) found.push(text.slice(start, index));
    }
  }
  return found;
}

function scopeItemCovers(item: string, phaseId: string): boolean | undefined {
  if (/^whole run$/i.test(item)) return true;
  const range = /^(\S+)\s*(?:to|–|-)\s*(\S+)$/.exec(item);
  if (range) {
    const [, from, to] = range as unknown as [string, string, string];
    if (
      !phaseIdPattern.test(from) ||
      !phaseIdPattern.test(to) ||
      compareNaturalId(from, to) > 0
    )
      return undefined;
    return (
      compareNaturalId(from, phaseId) <= 0 && compareNaturalId(phaseId, to) <= 0
    );
  }
  return phaseIdPattern.test(item) ? item === phaseId : undefined;
}

/**
 * Read a constraint bullet's scope and whether it covers a phase.
 *
 * Details: each parenthesis holding a `;` scopes the sentence before it, as in
 * `(the user, 2026-11-09; P3 to P10)`: its scope is the text after the last
 * `;`, a list split on commas and "and" of `whole run`, a phase (`P4`) or a
 * range (`P3 to P10`). The bullet covers the phase when any scope does.
 * Phases compare in natural id order. A bullet with no scope, or with a scope
 * that cannot be read (a reversed range among them), covers every phase, so
 * no constraint is dropped silently.
 */
export function constraintScope(
  bullet: string,
  phaseId: string,
): ConstraintScope {
  const scopes = parentheses(bullet.replace(/\s+/g, " "))
    .filter((inner) => inner.includes(";"))
    .map((inner) => inner.slice(inner.lastIndexOf(";") + 1).trim());
  if (scopes.length === 0) return { covers: true };
  const verdicts = scopes.flatMap((scope) => {
    const items = scope.split(/\s*,\s*|\s+and\s+/).filter(Boolean);
    return items.length === 0
      ? [undefined]
      : items.map((item) => scopeItemCovers(item, phaseId));
  });
  if (verdicts.includes(undefined)) return { covers: true };
  return { scope: scopes.join("; "), covers: verdicts.includes(true) };
}

/**
 * The bullets of the `## Constraints` section of an Epic description, each
 * with its continuation lines and its first line's index in the text. A blank
 * line inside a bullet is kept when an indented line follows it.
 */
export function constraintBullets(
  description: string,
): readonly { readonly text: string; readonly index: number }[] {
  const lines = description.split("\n");
  const heading = lines.findIndex((line) =>
    /^#{1,6}\s+Constraints\s*$/i.test(line.trim()),
  );
  if (heading < 0) return [];
  const bullets: { lines: string[]; index: number }[] = [];
  let open: { lines: string[]; index: number } | undefined;
  for (let index = heading + 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (/^#{1,6}\s/.test(line.trim())) break;
    if (/^[-*+]\s+/.test(line)) {
      open = { lines: [line], index };
      bullets.push(open);
    } else if (open && (!line.trim() || /^\s/.test(line))) {
      open.lines.push(line);
    } else open = undefined;
  }
  return bullets.map(({ lines: bulletLines, index }) => {
    while (!bulletLines.at(-1)!.trim()) bulletLines.pop();
    return { text: bulletLines.join("\n"), index };
  });
}

const declarationNames = {
  R: ["requirement", "requirements"],
  I: ["invariant", "invariants"],
  T: ["test", "tests"],
} as const;

/** A whole Spec in one line: its location and how many requirements, invariants and tests it holds. */
function specSummary(
  discovery: RepositoryDiscovery,
  id: string,
  filePath: string,
): string | undefined {
  if (!id.startsWith("@spec.") || recordOf(id) !== id) return undefined;
  const model = discovery.specs.find(({ path }) => path === filePath)?.model;
  if (!model) return undefined;
  const counts = (
    Object.entries(declarationNames) as [
      keyof typeof declarationNames,
      readonly [string, string],
    ][]
  ).flatMap(([kind, [one, many]]) => {
    const count = model.declarations.filter(
      (item) => item.kind === kind,
    ).length;
    return count > 0 ? [`${count} ${count === 1 ? one : many}`] : [];
  });
  return oneLine(
    [...model.header.location.slice(0, 1), ...counts].join(", "),
    100,
  );
}

function physicalLine(
  source: string | undefined,
  text: string,
  fallback: number,
): number {
  if (source === undefined) return fallback;
  const lines = source.split("\n");
  const key = (text.split("\n")[0] ?? "").trim().slice(0, 24);
  const found = lines.findIndex(
    (line, index) => index >= fallback - 1 && line.includes(key),
  );
  return found < 0 ? fallback : found + 1;
}

/**
 * Assemble the brief for one Task from a discovered repository.
 *
 * Details: the Task as `show` reports it; its phase card; one pointer per Spec
 * or Plan item the Task links (relationship fields and prose) and per Spec
 * whose relationship field links the Task (`spec-trace`): id, place, how it is
 * linked and a short title, never its body (`show` opens it); the Epic's
 * `## Constraints` bullets whose scope covers the Task's phase; and one line
 * (time, place, first sentence) per Epic note that links the Task or a listed
 * item. An object inside a listed whole record is not listed again, and a note
 * linking one counts. Record links from the Task that resolve to nothing are
 * `missing`. Returns a message when the reference names no Task.
 */
export function workflowBrief(
  discovery: RepositoryDiscovery,
  reference: string,
): Omit<WorkflowBrief, "valid"> | string {
  const selector = taskReferencePattern.exec(reference);
  if (!selector)
    return `Brief needs a Task reference such as @task.EPIC.T1, not ${reference}.`;
  const [, epicId, taskId] = selector as unknown as [string, string, string];
  const phase = discovery.phases.find(
    ({ model }) =>
      model.epicId === epicId && model.tasks.some(({ id }) => id === taskId),
  );
  const task = phase?.model.tasks.find(({ id }) => id === taskId);
  if (!phase || !task) return `Task reference ${reference} does not resolve.`;
  const declared = declaredObjects(discovery);
  const context: ReferenceContext = {
    artifactKind: "task",
    artifactId: epicId,
  };

  const structural: WorkflowLink[] = (
    [
      ["derives_from", task.derivesFrom],
      ["satisfies", task.satisfies],
    ] as const
  ).flatMap(([via, references]) =>
    references.map((ref) => ({
      filePath: phase.path,
      line: ref.line,
      target: `@plan.${ref.planId}${ref.objectId === undefined ? "" : `.${ref.objectId}`}`,
      written: ref.value,
      via,
      kind: "record" as const,
    })),
  );
  const taskLinks: WorkflowLink[] = (
    [
      ["parent", task.parent],
      ["blocked_by", task.blockedBy],
    ] as const
  ).flatMap(([via, references]) =>
    references.map((ref) => ({
      filePath: phase.path,
      line: ref.line,
      target: `@task.${ref.epicId}.${ref.taskId}`,
      written: ref.value,
      via,
      kind: "record" as const,
    })),
  );
  const prose = [
    { line: task.line, text: task.title },
    { line: task.line, text: task.description },
    { line: task.line, text: task.acceptance },
    { line: task.line, text: task.deletionReason },
    ...task.comments.map(({ line, text }) => ({ line, text })),
  ].flatMap(({ line, text }) =>
    text
      ? proseLinksIn({
          filePath: phase.path,
          line,
          text,
          context,
          ...(phase.source === undefined ? {} : { source: phase.source }),
        })
      : [],
  );
  const records = [...structural, ...taskLinks, ...prose].filter(
    (link) => link.kind === "record",
  );
  const missing = records
    .filter((link) => link.malformed || !declared.has(link.target))
    .map(({ target, via, filePath, line }) => ({
      id: target,
      via,
      filePath,
      line,
    }));

  const specPaths = new Map(
    discovery.specs.map(({ path, model }) => [path, `@spec.${model.name}`]),
  );
  const traces = workflowLinks({
    plans: [],
    epics: [],
    logs: [],
    phases: [],
    specs: discovery.specs,
  })
    .filter((link) => link.via !== "prose" && link.target === reference)
    .flatMap((link) => {
      const id = specPaths.get(link.filePath);
      return id ? [{ id, via: "spec-trace" as const }] : [];
    });
  const candidates = [
    ...[...structural, ...prose]
      .filter(
        (link) =>
          !link.malformed &&
          /^@(?:spec|plan)\./.test(link.target) &&
          declared.has(link.target),
      )
      .map((link) => ({
        id: link.target,
        via: link.via as "derives_from" | "satisfies" | "prose",
      })),
    ...traces,
  ];
  const listed = new Map<string, (typeof candidates)[number]>();
  for (const candidate of candidates)
    if (!listed.has(candidate.id)) listed.set(candidate.id, candidate);
  const specs = [...listed.values()]
    .filter(({ id }) => recordOf(id) === id || !listed.has(recordOf(id)))
    .map(({ id, via }) => {
      const place = declared.get(id)!;
      const source = sourceOf(discovery, place.filePath) ?? "";
      return {
        id,
        via,
        filePath: place.filePath,
        line: place.line,
        title:
          specSummary(discovery, id, place.filePath) ??
          itemTitle(
            id,
            recordOf(id) === id ? source : excerpt(source, place.line),
          ),
      };
    });
  const listedIds = new Set(specs.map(({ id }) => id));
  const listedRecords = new Set(specs.map(({ id }) => recordOf(id)));
  const relevant = (target: string) =>
    target === reference ||
    listedIds.has(target) ||
    listedRecords.has(target) ||
    listedIds.has(recordOf(target));

  const epic = discovery.epics.find(({ model }) => model.id === epicId);
  const constraints = constraintBullets(epic?.model.description ?? "").flatMap(
    ({ text }) => {
      const scope = constraintScope(text, phase.model.id);
      if (!scope.covers) return [];
      return [
        {
          filePath: epic!.path,
          line: physicalLine(epic!.source, text, epic!.model.line),
          text,
          ...(scope.scope === undefined ? {} : { scope: scope.scope }),
        },
      ];
    },
  );

  const notes = epicNotes(discovery, epicId)
    .filter((note) => {
      const source = sourceOf(discovery, note.filePath);
      return proseLinksIn({
        filePath: note.filePath,
        line: note.line,
        text: note.text,
        context,
        ...(source === undefined ? {} : { source }),
      }).some((link) => link.kind === "record" && relevant(link.target));
    })
    .map(({ timestamp, filePath, line, text }) => ({
      timestamp,
      filePath,
      line,
      text: oneLine(firstSentence(text), 120),
    }));

  const documents = documentsOf(discovery).flatMap((artifact) => {
    const line = firstLinkLine(artifact.source ?? "", reference);
    return line === undefined
      ? []
      : [
          {
            address: documentAddress(artifact),
            ...(artifact.model.title === undefined
              ? {}
              : { title: artifact.model.title }),
            ...(artifact.model.frontmatter?.status === undefined
              ? {}
              : {
                  status: {
                    value: artifact.model.frontmatter.status.value,
                    date: artifact.model.frontmatter.status.date,
                  },
                }),
            filePath: artifact.path,
            line,
          },
        ];
  });
  const about = (verb: string) =>
    taggedItems(discovery)
      .filter((item) => item.verb === verb && writesLink(item.paragraph, reference))
      .map(({ paragraph: _paragraph, slug: _slug, ...item }) => ({
        ...item,
        text: oneLine(firstSentence(item.text), 120),
      }));
  const decisions = about("decided");
  const questions = about("open");

  return {
    task: {
      ...projectTask({
        epicId,
        phaseId: phase.model.id,
        filePath: phase.path,
        task,
      }),
      line: task.line,
    },
    phase: {
      ...projectPhase(phase.model),
      filePath: phase.path,
      line: phase.model.line,
    },
    specs,
    constraints,
    notes,
    missing,
    ...(documents.length === 0 ? {} : { documents }),
    ...(decisions.length === 0 ? {} : { decisions }),
    ...(questions.length === 0 ? {} : { questions }),
  };
}

/**
 * Run `query.brief`.
 *
 * Details: one full check; the brief is built even when the check fails, and
 * `valid` says whether it passed. A reference that names no Task is
 * `QUERY_NOT_FOUND`.
 */
export async function executeWorkflowQueryBrief(
  request: WorkflowQueryBriefRequest,
) {
  const root = resolve(request.root);
  const common = {
    version: 1 as const,
    op: "query.brief" as const,
    root,
    ...(request.requestId === undefined
      ? {}
      : { requestId: request.requestId }),
  };
  try {
    const checked = await checkRepositoryWithDiscovery(root);
    const brief = workflowBrief(checked.discovery, request.input.reference);
    if (typeof brief === "string")
      return {
        ...common,
        ok: false as const,
        error: { code: "QUERY_NOT_FOUND" as const, message: brief },
      };
    return {
      ...common,
      ok: true as const,
      data: { valid: checked.result.ok, ...brief },
    };
  } catch (error) {
    return {
      ...common,
      ok: false as const,
      error: {
        code: "QUERY_FAILED" as const,
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

function indented(text: string, pad = "  "): string[] {
  return text
    .split("\n")
    .map((line) => (line ? `${pad}${escapeTerminalControls(line)}` : ""));
}

function section(title: string, lines: readonly string[]): string[] {
  return [title, ...(lines.length ? lines : ["  None."]), ""];
}

/** The human view of a brief: phase card, Task, links, constraints, notes. */
export function renderWorkflowBrief(brief: WorkflowBrief): string {
  const task = Schema.decodeUnknownSync(Schema.JsonObject)({
    ...brief.task,
    filePath: `${brief.task.filePath}:${brief.task.line}`,
  });
  const phase = Schema.decodeUnknownSync(Schema.JsonObject)(brief.phase);
  const lines = [
    ...(brief.valid
      ? []
      : [
          `Repository check failed (run ${cmd("check")}); brief built anyway.`,
          "",
        ]),
    ...section("Phase", [
      ...humanPhaseCardLines(phase).slice(0, 1),
      `  File: ${escapeTerminalControls(`${brief.phase.filePath}:${brief.phase.line}`)}`,
      ...humanPhaseCardLines(phase).slice(1),
    ]),
    ...section("Task", humanTaskLines(task)),
    ...section(
      "Links",
      brief.specs.map(({ id, via, filePath, line, title }) =>
        escapeTerminalControls(`${id} ${filePath}:${line} (${via}) ${title}`),
      ),
    ),
    ...section(
      "Constraints",
      brief.constraints.flatMap(({ filePath, line, text, scope }) => [
        escapeTerminalControls(
          `${filePath}:${line}${scope === undefined ? " (scope not read; included)" : ""}`,
        ),
        ...indented(text),
      ]),
    ),
    ...section(
      "Notes",
      brief.notes.map(({ timestamp, filePath, line, text }) =>
        escapeTerminalControls(`${timestamp} ${filePath}:${line} ${text}`),
      ),
    ),
    ...(brief.documents
      ? section(
          "Documents",
          brief.documents.map(({ address, title, status, filePath, line }) =>
            escapeTerminalControls(
              `${address}${status === undefined ? "" : ` [${status.value} ${status.date}]`} ${filePath}:${line}${title === undefined ? "" : ` ${title}`}`,
            ),
          ),
        )
      : []),
    ...(["decisions", "questions"] as const).flatMap((key) =>
      brief[key]
        ? section(
            key === "decisions" ? "Decisions" : "Questions",
            brief[key].map(
              ({ address, verb, judge, date, detail, text, filePath, line }) =>
                escapeTerminalControls(
                  `${address} ${filePath}:${line} [${verb}: ${judge === undefined ? "" : `${judge} `}${date}${detail === undefined ? "" : `; ${detail}`}] ${text}`,
                ),
            ),
          )
        : [],
    ),
    ...(brief.missing.length
      ? section(
          "Missing",
          brief.missing.map(({ id, via, filePath, line }) =>
            escapeTerminalControls(`  ${filePath}:${line} ${via} ${id}`),
          ),
        )
      : []),
  ];
  while (lines.at(-1) === "") lines.pop();
  return `${lines.join("\n")}\n`;
}
