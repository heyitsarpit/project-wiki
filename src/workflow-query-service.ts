import { Result, Schema } from "effect";
import { TaskStatusSchema } from "./workflow-schema.js";
import {
  cutRows,
  everyRow,
  textRows,
  type RowBudget,
} from "./workflow-output-budget.js";

import { checkRepositoryWithDiscovery } from "./repository-check.js";
import type {
  CheckedRepositorySnapshot,
  RepositoryArtifactCodecObserver,
} from "./repository-check.js";
import {
  getEpicProgressDetail,
  getPhaseProgressDetail,
  getTaskReadinessDetail,
  getTaskReadinessSummaries,
} from "./repository-graph.js";
import type {
  TaskReadiness,
  TaskReadinessReason,
  TaskReadinessSummary,
} from "./repository-graph.js";
import { compareRepositoryText } from "./repository-order.js";
import { modelJson } from "./spec-model-json.js";
import { collectSpecReferences } from "./workflow-workspace.js";
import { supersessionFacts, supersessions } from "./workflow-supersession.js";
import { parseQualifiedReference } from "./spec-references.js";
import type {
  RepositoryDiagnostic,
  RepositoryDiscovery,
} from "./repository.js";
import { epicNotes } from "./workflow-epic-log.js";
import { excerpt, sourceOf } from "./workflow-item-text.js";
import { declaredObjects } from "./workflow-links.js";
import {
  itemJson,
  itemRow,
  parseRecordReference,
} from "./workflow-document-query.js";
import { proseFieldItems } from "./workflow-prose-items.js";
import type {
  EpicModel,
  EpicNote,
  PhaseTasksModel,
  TaskModel,
} from "./workflow-artifacts.js";
import type { WorkflowQueryRequest } from "./workflow-application.js";

/** A Task with the Epic, phase and file it belongs to. */
export interface TaskRecord {
  readonly epicId: string;
  readonly phaseId: string;
  readonly filePath: string;
  readonly task: TaskModel;
}

interface ReadinessProjection {
  readonly ready: boolean;
  readonly reasons: readonly TaskReadinessReason[];
  readonly unresolvedBlockers?: readonly string[];
}

export type WorkflowQueryExecution =
  | { readonly kind: "success"; readonly data: Schema.JsonObject }
  | {
      readonly kind: "invalid";
      readonly diagnostics: readonly RepositoryDiagnostic[];
    }
  | { readonly kind: "not-found"; readonly message: string }
  | { readonly kind: "failure"; readonly message: string };

/** Order ids such as `P2`, `P10`, `T3a1` by their number and letter segments. */
export function compareNaturalId(left: string, right: string): number {
  const leftSegments = left.slice(1).match(/\d+|[A-Za-z]+/g) ?? [];
  const rightSegments = right.slice(1).match(/\d+|[A-Za-z]+/g) ?? [];
  for (
    let index = 0;
    index < Math.min(leftSegments.length, rightSegments.length);
    index += 1
  ) {
    const a = leftSegments[index]!;
    const b = rightSegments[index]!;
    const numericA = /^\d+$/.test(a);
    const numericB = /^\d+$/.test(b);
    const order =
      numericA && numericB
        ? compareIntegerSegments(a, b)
        : compareRepositoryText(a, b);
    if (order !== 0) return order;
  }
  return (
    leftSegments.length - rightSegments.length ||
    compareRepositoryText(left, right)
  );
}

function compareIntegerSegments(left: string, right: string): number {
  const normalizedLeft = left.replace(/^0+(?=\d)/, "");
  const normalizedRight = right.replace(/^0+(?=\d)/, "");
  return (
    normalizedLeft.length - normalizedRight.length ||
    compareRepositoryText(normalizedLeft, normalizedRight)
  );
}

function taskRecords(discovery: RepositoryDiscovery): TaskRecord[] {
  return discovery.phases.flatMap(({ path, model }) =>
    model.tasks.map((task) => ({
      epicId: model.epicId,
      phaseId: model.id,
      filePath: path,
      task,
    })),
  );
}

function compareTaskRecords(left: TaskRecord, right: TaskRecord): number {
  return (
    compareRepositoryText(left.epicId, right.epicId) ||
    compareNaturalId(left.phaseId, right.phaseId) ||
    compareNaturalId(left.task.id, right.task.id) ||
    compareRepositoryText(left.filePath, right.filePath)
  );
}

function sortTaskRecords(records: TaskRecord[]): TaskRecord[] {
  return records.sort(compareTaskRecords);
}

function taskIdentity(epicId: string, taskId: string): string {
  return `${epicId}\u0000${taskId}`;
}

function taskKey(record: Pick<TaskRecord, "epicId" | "task">): string {
  return `@task.${record.epicId}.${record.task.id}`;
}

function projectReadiness(readiness: ReadinessProjection) {
  return {
    ready: readiness.ready,
    reasons: readiness.reasons,
    ...(readiness.unresolvedBlockers
      ? { unresolvedBlockers: readiness.unresolvedBlockers }
      : {}),
  };
}

/** A Task as `show @task` reports it. */
export function projectTask(
  record: TaskRecord,
  readiness?: ReadinessProjection,
) {
  return {
    id: record.task.id,
    epicId: record.epicId,
    phaseId: record.phaseId,
    filePath: record.filePath,
    title: record.task.title,
    status: record.task.status,
    ...(record.task.supersededBy
      ? { supersededBy: record.task.supersededBy.value }
      : {}),
    priority: record.task.priority,
    ...(record.task.assignee ? { assignee: record.task.assignee } : {}),
    ...(record.task.workType ? { workType: record.task.workType } : {}),
    labels: record.task.labels,
    ...(record.task.deferUntil ? { deferUntil: record.task.deferUntil } : {}),
    ...(record.task.description
      ? { description: record.task.description }
      : {}),
    ...(record.task.acceptance ? { acceptance: record.task.acceptance } : {}),
    ...(record.task.deletionReason
      ? { deletionReason: record.task.deletionReason }
      : {}),
    comments: record.task.comments.map(({ timestamp, text }) => ({
      timestamp,
      text,
    })),
    parent: record.task.parent.map(({ value }) => value),
    blockedBy: record.task.blockedBy.map(({ value }) => value),
    derivesFrom: record.task.derivesFrom.map(({ value }) => value),
    satisfies: record.task.satisfies.map(({ value }) => value),
    ...(readiness ? { readiness: projectReadiness(readiness) } : {}),
  };
}

function projectEpic(epic: EpicModel, notes: readonly EpicNote[]) {
  return {
    kind: "epic" as const,
    id: epic.id,
    title: epic.title,
    status: epic.status,
    ...(epic.description ? { description: epic.description } : {}),
    blockedBy: epic.blockedBy.map(({ value }) => value),
    derivesFrom: epic.derivesFrom.map(({ value }) => value),
    ...(epic.skill ? { skill: epic.skill } : {}),
    ...(epic.run ? { run: epic.run } : {}),
    ...(epic.instructions ? { instructions: epic.instructions } : {}),
    ...(epic.cadence ? { cadence: epic.cadence } : {}),
    ...(epic.stops ? { stops: epic.stops } : {}),
    ...(notes.length
      ? { notes: notes.map(({ timestamp, text }) => ({ timestamp, text })) }
      : {}),
  };
}

/** A phase card as `show @phase` reports it, without its Tasks. */
export function projectPhase(phase: PhaseTasksModel) {
  return {
    kind: "phase-tasks" as const,
    id: phase.id,
    epicId: phase.epicId,
    title: phase.title,
    ...(phase.description ? { description: phase.description } : {}),
    ...(phase.comments?.length
      ? {
          comments: phase.comments.map(({ timestamp, text }) => ({
            timestamp,
            text,
          })),
        }
      : {}),
  };
}

function buildChildrenByTask(
  records: readonly TaskRecord[],
): Map<string, TaskRecord[]> {
  const children = new Map<string, TaskRecord[]>();
  for (const record of records) {
    for (const parent of record.task.parent) {
      const parentKey = taskIdentity(parent.epicId, parent.taskId);
      const siblings = children.get(parentKey) ?? [];
      siblings.push(record);
      children.set(parentKey, siblings);
    }
  }
  for (const siblings of children.values()) {
    siblings.sort(
      (left, right) =>
        compareNaturalId(left.phaseId, right.phaseId) ||
        compareNaturalId(left.task.id, right.task.id) ||
        compareRepositoryText(left.filePath, right.filePath),
    );
  }
  return children;
}

interface TaskTreeNode extends Record<string, unknown> {
  children: TaskTreeNode[];
}

function taskSubtree(
  root: TaskRecord,
  childrenByTask: ReadonlyMap<string, readonly TaskRecord[]>,
): TaskTreeNode {
  const tree: TaskTreeNode = { ...projectTask(root), children: [] };
  const visited = new Set([taskIdentity(root.epicId, root.task.id)]);
  const stack = [{ record: root, node: tree }];
  while (stack.length) {
    const current = stack.pop()!;
    const children =
      childrenByTask.get(
        taskIdentity(current.record.epicId, current.record.task.id),
      ) ?? [];
    const pendingChildren: Array<{
      readonly record: TaskRecord;
      readonly node: TaskTreeNode;
    }> = [];
    for (const child of children) {
      const identity = taskIdentity(child.epicId, child.task.id);
      if (visited.has(identity)) continue;
      visited.add(identity);
      const childNode: TaskTreeNode = {
        ...projectTask(child),
        children: [],
      };
      current.node.children.push(childNode);
      pendingChildren.push({ record: child, node: childNode });
    }
    for (let index = pendingChildren.length - 1; index >= 0; index -= 1) {
      stack.push(pendingChildren[index]!);
    }
  }
  return tree;
}

function readinessForTask(
  checked: CheckedRepositorySnapshot,
  record: TaskRecord,
): TaskReadiness {
  const readiness = getTaskReadinessDetail(
    checked,
    record.epicId,
    record.task.id,
  );
  if (!readiness)
    throw new Error(`Task ${taskKey(record)} disappeared during query.`);
  return readiness;
}

function taskRecordFromSummary(summary: TaskReadinessSummary): TaskRecord {
  return {
    epicId: summary.epicId,
    phaseId: summary.phaseId,
    filePath: summary.filePath,
    task: summary.task,
  };
}

function listQuery(
  checked: CheckedRepositorySnapshot,
  discovery: RepositoryDiscovery,
  input: Extract<WorkflowQueryRequest, { op: "query.list" }>["input"],
): unknown {
  if (input.kind === "spec") {
    return {
      specs: [...discovery.specs]
        .sort(
          (left, right) =>
            compareRepositoryText(left.model.name, right.model.name) ||
            compareRepositoryText(left.path, right.path),
        )
        .map(({ path, model }) => ({
          name: model.name,
          filePath: path,
          header: model.header,
        })),
    };
  }
  if (input.kind === "epic") {
    const text = input.text?.toLowerCase();
    const epics = discovery.epics
      .map(({ model }) => model)
      .filter((epic) => !input.epic || epic.id === input.epic)
      .filter((epic) => !input.status || epic.status === input.status)
      .filter(
        (epic) =>
          !text ||
          `${epic.id} ${epic.title} ${epic.description ?? ""}`
            .toLowerCase()
            .includes(text),
      )
      .sort((left, right) => compareRepositoryText(left.id, right.id))
      .map((epic) => projectEpic(epic, epicNotes(discovery, epic.id)));
    return { epics };
  }

  const records = taskRecords(discovery);
  const text = input.text?.toLowerCase();
  const summaries =
    input.ready || input.blocked
      ? getTaskReadinessSummaries(checked)
      : undefined;
  const readinessByTask = summaries
    ? new Map(
        summaries.map((summary) => [
          taskIdentity(summary.epicId, summary.task.id),
          summary,
        ]),
      )
    : undefined;
  const matchingRecords = records.filter((record) => {
    const task = record.task;
    const searchable =
      `${task.id} ${task.title} ${task.description ?? ""}`.toLowerCase();
    if (text && !searchable.includes(text)) return false;
    if (input.status && task.status !== input.status) return false;
    if (input.epic && record.epicId !== input.epic) return false;
    if (input.phase && record.phaseId !== input.phase) return false;
    if (input.assignee && task.assignee !== input.assignee) return false;
    if (input.priority && task.priority !== input.priority) return false;
    if (input.label && !task.labels.includes(input.label)) return false;

    const readiness = readinessByTask?.get(
      taskIdentity(record.epicId, task.id),
    );
    if (readinessByTask && !readiness) {
      throw new Error(
        `Task ${taskKey(record)} disappeared during readiness query.`,
      );
    }
    if (input.ready && !readiness?.ready) return false;
    if (input.blocked && !readiness?.blocked) return false;
    return true;
  });
  const tasks = sortTaskRecords(matchingRecords).map((record) =>
    projectTask(
      record,
      input.blocked
        ? readinessForTask(checked, record)
        : readinessByTask?.get(taskIdentity(record.epicId, record.task.id)),
    ),
  );
  if (!input.ready || tasks.length > 0 || !summaries) return { tasks };
  return {
    tasks,
    why: noReadyReasons(
      summaries.filter(
        (summary) =>
          (!input.epic || summary.epicId === input.epic) &&
          (!input.phase || summary.phaseId === input.phase),
      ),
    ),
  };
}

type ShowSelector =
  | {
      readonly kind: "item";
      readonly record: "spec" | "plan";
      readonly id: string;
      readonly objectId: string;
    }
  | { readonly kind: "spec"; readonly id: string }
  | { readonly kind: "plan"; readonly id: string }
  | { readonly kind: "task"; readonly epicId: string; readonly id: string }
  | { readonly kind: "epic"; readonly id: string }
  | { readonly kind: "phase"; readonly epicId: string; readonly id: string };

function parseShowSelector(value: string): ShowSelector | undefined {
  const identifier = "([A-Za-z][A-Za-z0-9_-]*)";
  const item = new RegExp(
    `^@(spec|plan)\\.${identifier}\\.${identifier}$`,
  ).exec(value);
  if (item)
    return {
      kind: "item",
      record: item[1] as "spec" | "plan",
      id: item[2]!,
      objectId: item[3]!,
    };
  const spec = new RegExp(`^@spec\\.${identifier}$`).exec(value);
  if (spec) return { kind: "spec", id: spec[1]! };
  const plan = new RegExp(`^@plan\\.${identifier}$`).exec(value);
  if (plan) return { kind: "plan", id: plan[1]! };
  const task = new RegExp(
    `^@task\\.${identifier}\\.(T\\d+(?:[A-Za-z]\\d*)*)$`,
  ).exec(value);
  if (task) return { kind: "task", epicId: task[1]!, id: task[2]! };
  const epic = new RegExp(`^@epic\\.${identifier}$`).exec(value);
  if (epic) return { kind: "epic", id: epic[1]! };
  const phase = new RegExp(
    `^@phase\\.${identifier}\\.(P\\d+(?:[A-Za-z]\\d*)*)$`,
  ).exec(value);
  if (phase) return { kind: "phase", epicId: phase[1]!, id: phase[2]! };
  return undefined;
}

const taskStatusValues: readonly string[] = TaskStatusSchema.literals;

/** Reject CLI-incompatible query combinations before dispatching a request. */
export function validateWorkflowQueryRequest(
  request: WorkflowQueryRequest,
): string | undefined {
  if (request.op === "query.references") {
    if (parseShowSelector(request.input.reference)?.kind !== "spec") {
      return "References require a whole Spec reference such as @spec.ID.";
    }
    return undefined;
  }
  if (request.op === "query.list") {
    const input = request.input;
    if (
      input.kind === "spec" &&
      (input.ready ||
        input.blocked ||
        [
          input.text,
          input.status,
          input.epic,
          input.phase,
          input.assignee,
          input.priority,
          input.label,
        ].some((value) => value !== undefined))
    ) {
      return "Spec listing does not accept filters.";
    }
    if (input.kind === "epic" && (input.ready || input.blocked)) {
      return "--ready and --blocked require task listing.";
    }
    if (
      input.kind === "task" &&
      input.status !== undefined &&
      !taskStatusValues.includes(input.status)
    ) {
      return `--status must be one of ${taskStatusValues.join(", ")} for tasks.`;
    }
    if (input.kind === "task" && input.ready && input.blocked) {
      return "--ready and --blocked cannot be combined.";
    }
    if (
      input.kind === "epic" &&
      [input.phase, input.assignee, input.priority, input.label].some(
        (value) => value !== undefined,
      )
    ) {
      return "--phase, --assignee, --priority, and --label require task listing.";
    }
    return undefined;
  }

  if (request.op === "query.show") {
    const input = request.input;
    if (input.tree && input.why) {
      return "--tree and --why cannot be combined.";
    }
    const selector = parseShowSelector(input.reference);
    if (!selector) return `Invalid query reference: ${input.reference}`;
    if (input.why && selector.kind !== "task") {
      return "--why requires a task reference.";
    }
    if (
      input.tree &&
      (selector.kind === "spec" ||
        selector.kind === "plan" ||
        selector.kind === "item")
    ) {
      return "--tree requires a task, Epic, or phase reference.";
    }
  }
  return undefined;
}

/** The tagged items in the prose of one record: those whose address is the record's address and a slug. */
function proseItemsQuery(
  discovery: RepositoryDiscovery,
  reference: string,
): { readonly data: unknown } | { readonly notFound: string } {
  const owner = parseRecordReference(reference);
  const known =
    owner !== undefined &&
    owner.slug === undefined &&
    (owner.kind === "phase"
      ? discovery.phases.some(
          ({ model }) => `@phase.${model.epicId}.${model.id}` === reference,
        )
      : declaredObjects(discovery).has(reference));
  if (!known)
    return { notFound: `Record reference ${reference} does not resolve.` };
  return {
    data: {
      reference,
      items: proseFieldItems(discovery)
        .items.filter(({ address }) => address.startsWith(`${reference}#`))
        .map(itemJson),
    },
  };
}

function showQuery(
  checked: CheckedRepositorySnapshot,
  discovery: RepositoryDiscovery,
  input: Extract<WorkflowQueryRequest, { op: "query.show" }>["input"],
): { readonly data: unknown } | { readonly notFound: string } {
  if (input.items) return proseItemsQuery(discovery, input.reference);
  const selector = parseShowSelector(input.reference);
  if (!selector)
    return { notFound: `Invalid query reference: ${input.reference}` };

  if (selector.kind === "item") {
    const place = declaredObjects(discovery).get(input.reference);
    if (!place)
      return {
        notFound: `Item reference ${input.reference} does not resolve.`,
      };
    return {
      data: {
        item: {
          id: input.reference,
          filePath: place.filePath,
          line: place.line,
          text: excerpt(sourceOf(discovery, place.filePath) ?? "", place.line),
        },
      },
    };
  }

  if (selector.kind === "spec") {
    const artifact = discovery.specs.find(
      ({ model }) => model.name === selector.id,
    );
    return artifact
      ? {
          data: {
            spec: {
              filePath: artifact.path,
              ...modelJson(artifact.model),
              ...supersessionFacts(discovery, `@spec.${selector.id}`),
            },
          },
        }
      : { notFound: `Spec reference ${input.reference} does not resolve.` };
  }

  if (selector.kind === "plan") {
    const artifact = discovery.plans.find(
      ({ model }) => model.id === selector.id,
    );
    if (!artifact)
      return {
        notFound: `Plan reference ${input.reference} does not resolve.`,
      };
    const model = artifact.model;
    const objects = (items: typeof model.outcomes) =>
      items.map(({ id, title, description }) => ({
        id,
        title,
        ...(description ? { description } : {}),
      }));
    return {
      data: {
        plan: {
          id: model.id,
          filePath: artifact.path,
          title: model.title,
          ...(model.status ? { status: model.status } : {}),
          ...supersessionFacts(discovery, `@plan.${model.id}`),
          goal: model.goal,
          outcomes: objects(model.outcomes),
          decisions: objects(model.decisions),
          constraints: objects(model.constraints),
          questions: objects(model.questions),
          verification: objects(model.verification),
        },
      },
    };
  }

  if (selector.kind === "task") {
    const records = taskRecords(discovery);
    const matchesSelector = (record: TaskRecord) =>
      record.epicId === selector.epicId && record.task.id === selector.id;
    const selectedRecords = sortTaskRecords(
      input.tree ? records : records.filter(matchesSelector),
    );
    const selected = selectedRecords.find(matchesSelector);
    if (!selected) {
      return {
        notFound: `Task reference ${input.reference} does not resolve.`,
      };
    }
    const readiness = input.why
      ? readinessForTask(checked, selected)
      : undefined;
    if (input.tree) {
      return {
        data: {
          tree: taskSubtree(selected, buildChildrenByTask(selectedRecords)),
        },
      };
    }
    return {
      data: {
        task: {
          ...projectTask(selected, readiness),
          ...supersessionFacts(
            discovery,
            `@task.${selected.epicId}.${selected.task.id}`,
          ),
        },
      },
    };
  }

  if (selector.kind === "epic") {
    const epic = discovery.epics.find(
      ({ model }) => model.id === selector.id,
    )?.model;
    if (!epic) {
      return {
        notFound: `Epic reference @epic.${selector.id} does not resolve.`,
      };
    }
    const progress = getEpicProgressDetail(checked, epic.id);
    const phases = discovery.phases
      .filter(({ model }) => model.epicId === epic.id)
      .map(({ model }) => model)
      .sort((left, right) => compareNaturalId(left.id, right.id));
    const notes = epicNotes(discovery, epic.id);
    const tree = {
      ...projectEpic(epic, notes),
      phases: phases.map((phase) => ({
        ...projectPhase(phase),
        tasks: phase.tasks
          .map((task) => ({
            epicId: phase.epicId,
            phaseId: phase.id,
            filePath: phase.filePath,
            task,
          }))
          .sort((left, right) => compareNaturalId(left.task.id, right.task.id))
          .map((record) => projectTask(record)),
      })),
    };
    return {
      data: input.tree
        ? { tree, progress }
        : { epic: projectEpic(epic, notes), progress },
    };
  }

  const phaseArtifact = discovery.phases.find(
    ({ model }) => model.epicId === selector.epicId && model.id === selector.id,
  );
  if (!phaseArtifact) {
    return {
      notFound: `Phase reference @phase.${selector.epicId}.${selector.id} does not resolve.`,
    };
  }
  const phase = phaseArtifact.model;
  const progress = getPhaseProgressDetail(checked, phase.epicId, phase.id);
  const records = phase.tasks
    .map((task) => ({
      epicId: phase.epicId,
      phaseId: phase.id,
      filePath: phaseArtifact.path,
      task,
    }))
    .sort((left, right) => compareNaturalId(left.task.id, right.task.id));
  const tasks = records.map((record) => projectTask(record));
  return {
    data: input.tree
      ? { tree: { ...projectPhase(phase), tasks }, progress }
      : { phase: projectPhase(phase), progress, tasks },
  };
}

const taskPriorityRank: Record<TaskModel["priority"], number> = {
  max: 0,
  high: 1,
  medium: 2,
  low: 3,
};

function compareNextRecords(left: TaskRecord, right: TaskRecord): number {
  return (
    taskPriorityRank[left.task.priority] -
      taskPriorityRank[right.task.priority] ||
    compareNaturalId(left.task.id, right.task.id) ||
    compareRepositoryText(left.epicId, right.epicId) ||
    compareNaturalId(left.phaseId, right.phaseId) ||
    compareRepositoryText(left.filePath, right.filePath)
  );
}

function unknownListScope(
  discovery: RepositoryDiscovery,
  input: Extract<WorkflowQueryRequest, { op: "query.list" }>["input"],
): string | undefined {
  if (input.kind === "spec") return undefined;
  const { epic, phase } = input;
  if (
    epic !== undefined &&
    !discovery.epics.some(({ model }) => model.id === epic)
  )
    return `Epic reference @epic.${epic} does not resolve.`;
  if (
    input.kind === "task" &&
    phase !== undefined &&
    !discovery.phases.some(
      ({ model }) =>
        model.id === phase && (epic === undefined || model.epicId === epic),
    )
  )
    return epic === undefined
      ? `No Epic has a phase ${phase}.`
      : `Phase reference @phase.${epic}.${phase} does not resolve.`;
  return undefined;
}

function noReadyReasons(scoped: ReturnType<typeof getTaskReadinessSummaries>) {
  const byStatus: Record<string, number> = {};
  for (const summary of scoped)
    byStatus[summary.task.status] = (byStatus[summary.task.status] ?? 0) + 1;
  return {
    tasks: scoped.length,
    byStatus,
    blocked: scoped.filter((summary) => summary.blocked).length,
    inactiveEpics: [
      ...new Set(
        scoped
          .filter((summary) => summary.reasons.includes("epic-not-active"))
          .map((summary) => summary.epicId),
      ),
    ].sort(compareRepositoryText),
  };
}

function nextQuery(
  checked: CheckedRepositorySnapshot,
  epicFilter: string | undefined,
): unknown {
  const scoped = getTaskReadinessSummaries(checked).filter(
    (summary) => !epicFilter || summary.epicId === epicFilter,
  );
  const inProgress = sortTaskRecords(
    scoped
      .filter((summary) => summary.task.status === "in_progress")
      .map(taskRecordFromSummary),
  ).map((record) => projectTask(record));
  const winner = scoped
    .filter((summary) => summary.ready)
    .map(taskRecordFromSummary)
    .reduce<TaskRecord | undefined>(
      (selected, candidate) =>
        !selected || compareNextRecords(candidate, selected) < 0
          ? candidate
          : selected,
      undefined,
    );
  if (!winner) return { task: null, inProgress, why: noReadyReasons(scoped) };
  const readiness: ReadinessProjection = { ready: true, reasons: [] };
  return { task: projectTask(winner, readiness), inProgress };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function executeWorkflowQueryAgainstChecked(
  request: WorkflowQueryRequest,
  checked: CheckedRepositorySnapshot,
): WorkflowQueryExecution {
  if (!checked.result.ok) {
    return {
      kind: "invalid",
      diagnostics: checked.result.diagnostics,
    };
  }
  try {
    let data: unknown;
    if (request.op === "query.list") {
      const missing = unknownListScope(checked.discovery, request.input);
      if (missing) return { kind: "not-found", message: missing };
      data = listQuery(checked, checked.discovery, request.input);
    } else if (request.op === "query.show") {
      const result = showQuery(checked, checked.discovery, request.input);
      if ("notFound" in result)
        return { kind: "not-found", message: result.notFound };
      data = result.data;
    } else if (request.op === "query.references") {
      const selector = parseShowSelector(request.input.reference);
      const artifact = checked.discovery.specs.find(
        ({ model }) => model.name === selector?.id,
      );
      if (!artifact)
        return {
          kind: "not-found",
          message: `Spec reference ${request.input.reference} does not resolve.`,
        };
      const references = collectSpecReferences(checked.discovery);
      const replacements = supersessions(checked.discovery).map(
        ({ filePath, line, target }) => ({
          sourcePath: filePath,
          line,
          target,
          kind: "supersededBy",
        }),
      );
      data = {
        reference: request.input.reference,
        filePath: artifact.path,
        incoming: [
          ...references.filter((reference) => {
            const target = parseQualifiedReference(reference.target);
            return (
              target?.artifactKind === "spec" &&
              target.artifactId === artifact.model.name
            );
          }),
          ...replacements.filter(
            ({ target }) => target === `@spec.${artifact.model.name}`,
          ),
        ],
        outgoing: [
          ...references.filter(
            ({ sourcePath }) => sourcePath === artifact.path,
          ),
          ...replacements.filter(
            ({ sourcePath }) => sourcePath === artifact.path,
          ),
        ],
      };
    } else {
      const epicId = request.input.epic;
      if (
        epicId !== undefined &&
        !checked.discovery.epics.some(({ model }) => model.id === epicId)
      )
        return {
          kind: "not-found",
          message: `Epic reference @epic.${epicId} does not resolve.`,
        };
      data = nextQuery(checked, epicId);
    }
    return {
      kind: "success",
      data: Schema.decodeUnknownSync(Schema.JsonObject)(data),
    };
  } catch (error) {
    return { kind: "failure", message: errorMessage(error) };
  }
}

/** Execute read-only query operations against one fresh checked repository snapshot. */
export async function executeWorkflowQueryBatch(
  requests: readonly WorkflowQueryRequest[],
  observer?: RepositoryArtifactCodecObserver,
): Promise<readonly WorkflowQueryExecution[]> {
  if (requests.length === 0) return [];

  const root = requests[0]!.root;
  if (requests.some((request) => request.root !== root)) {
    return requests.map(() => ({
      kind: "failure",
      message: "A query batch must use one repository root.",
    }));
  }

  try {
    const checked = await checkRepositoryWithDiscovery(root, observer);
    return requests.map((request) =>
      executeWorkflowQueryAgainstChecked(request, checked),
    );
  } catch (error) {
    const message = errorMessage(error);
    return requests.map(() => ({ kind: "failure", message }));
  }
}

/** Execute one query through the same checked-snapshot path used by query batches. */
export async function executeWorkflowQuery(
  request: WorkflowQueryRequest,
): Promise<WorkflowQueryExecution> {
  return (await executeWorkflowQueryBatch([request]))[0]!;
}

function record(value: unknown): Schema.JsonObject | undefined {
  const decoded = Schema.decodeUnknownResult(Schema.JsonObject)(value);
  return Result.isSuccess(decoded) ? decoded.success : undefined;
}

function stringField(value: Schema.JsonObject, key: string): string {
  const field = value[key];
  return typeof field === "string" ? field : "";
}

function stringArray(value: Schema.JsonObject, key: string): readonly string[] {
  const field = value[key];
  return Array.isArray(field)
    ? field.filter((item): item is string => typeof item === "string")
    : [];
}

function jsonScalar(value: Schema.Json): string {
  if (typeof value === "string" || typeof value === "number")
    return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return JSON.stringify(value) ?? "";
}

function numberField(value: Schema.JsonObject, key: string): number {
  const field = value[key];
  return typeof field === "number" ? field : 0;
}

/** Show control characters as `\uXXXX` so record text cannot drive the terminal. */
export function escapeTerminalControls(value: string): string {
  if (!/\p{Cc}/u.test(value)) return value;
  return Array.from(value, (character) => {
    const codePoint = character.codePointAt(0)!;
    return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)
      ? `\\u${codePoint.toString(16).padStart(4, "0")}`
      : character;
  }).join("");
}

function humanTaskLine(
  task: Schema.JsonObject,
  indent = 0,
  withPhase = false,
): string {
  const phase = withPhase
    ? ` (${escapeTerminalControls(stringField(task, "phaseId"))})`
    : "";
  return `${" ".repeat(indent)}@task.${escapeTerminalControls(stringField(task, "epicId"))}.${escapeTerminalControls(stringField(task, "id"))} [${escapeTerminalControls(stringField(task, "status"))} ${escapeTerminalControls(stringField(task, "priority"))}] ${escapeTerminalControls(stringField(task, "title"))}${phase}`;
}

function humanBlock(label: string, text: string, indent: number): string[] {
  const pad = " ".repeat(indent);
  return [
    `${pad}${label}:`,
    ...text
      .split("\n")
      .map((line) => (line ? `${pad}  ${escapeTerminalControls(line)}` : "")),
  ];
}

function humanEntries(
  label: string,
  value: unknown,
  indent: number,
  last?: number,
): string[] {
  if (!Array.isArray(value) || value.length === 0) return [];
  const entries = last === undefined ? value : value.slice(-last);
  const pad = " ".repeat(indent);
  return [
    `${pad}${label}${last !== undefined && value.length > entries.length ? ` (last ${entries.length} of ${value.length})` : ""}:`,
    ...entries.flatMap((entry) => {
      const item = record(entry);
      if (!item) return [];
      const [first = "", ...rest] = stringField(item, "text").split("\n");
      return [
        `${pad}  ${escapeTerminalControls(stringField(item, "timestamp"))} ${escapeTerminalControls(first)}`,
        ...rest.map((line) =>
          line ? `${pad}    ${escapeTerminalControls(line)}` : "",
        ),
      ];
    }),
  ];
}

/** The lines `show @task` prints for one Task. */
export function humanTaskLines(task: Schema.JsonObject): string[] {
  return [humanTaskLine(task, 0, true), ...humanTaskDetail(task, 2)];
}

/** The lines `show @phase` prints for a phase card, without progress. */
export function humanPhaseCardLines(phase: Schema.JsonObject): string[] {
  const description = stringField(phase, "description");
  return [
    humanPhaseLine(phase),
    ...(description ? humanBlock("Description", description, 2) : []),
    ...humanEntries("Comments", phase.comments, 2),
  ];
}

function humanTaskDetail(task: Schema.JsonObject, indent: number): string[] {
  const pad = " ".repeat(indent);
  const fields = [
    ["Assignee", stringField(task, "assignee")],
    ["Work type", stringField(task, "workType")],
    ["Defer until", stringField(task, "deferUntil")],
    ["Labels", stringArray(task, "labels").join(", ")],
    ["Deletion reason", stringField(task, "deletionReason")],
  ] as const;
  return [
    `${pad}File: ${escapeTerminalControls(stringField(task, "filePath"))}`,
    ...fields.flatMap(([label, value]) =>
      value ? [`${pad}${label}: ${escapeTerminalControls(value)}`] : [],
    ),
    ...humanReferenceLines(task, indent),
    ...(stringField(task, "description")
      ? humanBlock("Description", stringField(task, "description"), indent)
      : []),
    ...(stringField(task, "acceptance")
      ? humanBlock("Acceptance", stringField(task, "acceptance"), indent)
      : []),
    ...humanEntries("Comments", task.comments, indent),
  ];
}

function humanObjectList(label: string, value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) return [];
  return [
    `${label}:`,
    ...value.flatMap((entry) => {
      const item = record(entry);
      if (!item) return [];
      const description = stringField(item, "description");
      return [
        `  ${escapeTerminalControls(stringField(item, "id"))}  ${escapeTerminalControls(stringField(item, "title"))}`,
        ...(description
          ? description
              .split("\n")
              .map((line) =>
                line ? `      ${escapeTerminalControls(line)}` : "",
              )
          : []),
      ];
    }),
  ];
}

function humanPlan(plan: Schema.JsonObject): string[] {
  const status = stringField(plan, "status");
  return [
    `@plan.${escapeTerminalControls(stringField(plan, "id"))}${status ? ` [${escapeTerminalControls(status)}]` : ""} ${escapeTerminalControls(stringField(plan, "title"))}`,
    `  File: ${escapeTerminalControls(stringField(plan, "filePath"))}`,
    ...humanReferenceLines(
      Object.fromEntries(
        Object.entries(plan).filter(([key]) =>
          ["supersededBy", "supersedes"].includes(key),
        ),
      ) as Schema.JsonObject,
      2,
    ),
    ...humanBlock("Goal", stringField(plan, "goal"), 2),
    ...(
      [
        "outcomes",
        "decisions",
        "constraints",
        "questions",
        "verification",
      ] as const
    ).flatMap((section) =>
      humanObjectList(
        `${section[0]!.toUpperCase()}${section.slice(1)}`,
        plan[section],
      ).map((line) => `  ${line}`),
    ),
  ];
}

function humanReferenceLines(
  task: Schema.JsonObject,
  indent: number,
): string[] {
  const references = [
    ["Parent", "parent"],
    ["Blocked by", "blockedBy"],
    ["Derived from", "derivesFrom"],
    ["Satisfies", "satisfies"],
  ] as const;
  const supersession = [
    ["Superseded by", "supersededBy"],
    ["Supersedes", "supersedes"],
  ] as const;
  return [
    ...references.flatMap(([label, key]) => {
      const values = stringArray(task, key);
      return values.length
        ? [
            `${" ".repeat(indent)}${label}: ${values.map(escapeTerminalControls).join(", ")}`,
          ]
        : [];
    }),
    ...supersession.flatMap(([label, key]) => {
      const raw = task[key];
      const values = typeof raw === "string" ? [raw] : stringArray(task, key);
      return values.length
        ? [
            `${" ".repeat(indent)}${label}: ${values.map(escapeTerminalControls).join(", ")}`,
          ]
        : [];
    }),
  ];
}

function humanEpicLine(epic: Schema.JsonObject): string {
  return `@epic.${escapeTerminalControls(stringField(epic, "id"))} [${escapeTerminalControls(stringField(epic, "status"))}] ${escapeTerminalControls(stringField(epic, "title"))}`;
}

function humanSpecLine(spec: Schema.JsonObject): string {
  const header = record(spec.header) ?? {};
  return `@spec.${escapeTerminalControls(stringField(spec, "name"))} [${stringArray(header, "status").map(escapeTerminalControls).join(", ")}] ${escapeTerminalControls(stringField(spec, "filePath"))}`;
}

function humanSpecFields(value: Schema.JsonObject, indent = 2): string[] {
  return Object.entries(value).flatMap(([key, field]) => {
    if (indent === 2 && (key === "name" || key === "filePath")) return [];
    if (indent > 2 && key === "supersededBy") return [];
    const label = escapeTerminalControls(
      key === "supersededBy"
        ? "superseded by"
        : key.replace(/([a-z])([A-Z])/g, "$1 $2"),
    );
    const prefix = `${" ".repeat(indent)}${label[0]!.toUpperCase()}${label.slice(1)}:`;
    if (Array.isArray(field)) {
      if (field.length === 0) return [];
      return field.every((item) => typeof item === "string")
        ? [
            `${prefix} ${field.map((item) => escapeTerminalControls(String(item))).join(", ")}`,
          ]
        : [
            prefix,
            ...field.flatMap((item) => {
              const itemRecord = record(item);
              return itemRecord ? humanSpecFields(itemRecord, indent + 2) : [];
            }),
          ];
    }
    const nested = record(field);
    return nested
      ? [prefix, ...humanSpecFields(nested, indent + 2)]
      : field === undefined
        ? []
        : [`${prefix} ${escapeTerminalControls(jsonScalar(field))}`];
  });
}

function humanPhaseLine(phase: Schema.JsonObject): string {
  return `@phase.${escapeTerminalControls(stringField(phase, "epicId"))}.${escapeTerminalControls(stringField(phase, "id"))} ${escapeTerminalControls(stringField(phase, "title"))}`;
}

function progressHumanLine(
  progress: Schema.JsonObject | undefined,
): string | undefined {
  if (!progress) return undefined;
  const counts = record(progress.statusCounts) ?? {};
  const statuses = Object.entries(counts)
    .sort(([left], [right]) => compareRepositoryText(left, right))
    .map(([status, count]) => `${status}=${jsonScalar(count)}`)
    .join(", ");
  return `Progress: ${numberField(progress, "totalLeafTasks")} leaf tasks; ${numberField(progress, "unfinishedLeafTasks")} unfinished, ${numberField(progress, "finishedLeafTasks")} finished, ${numberField(progress, "tombstoneLeafTasks")} tombstones${statuses ? `; ${statuses}` : ""}`;
}

function renderTaskTree(task: Schema.JsonObject, indent: number): string[] {
  const lines = [
    humanTaskLine(task, indent),
    ...humanReferenceLines(task, indent + 2),
  ];
  const children = task.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const childRecord = record(child);
      if (childRecord) lines.push(...renderTaskTree(childRecord, indent + 2));
    }
  }
  return lines;
}

/** Render the stable human argv view from the service's typed query data. */
function noReadyLines(why: Schema.JsonObject | undefined): string[] {
  const statuses = Object.entries(record(why?.byStatus) ?? {})
    .sort(([left], [right]) => compareRepositoryText(left, right))
    .map(
      ([status, count]) => `${typeof count === "number" ? count : 0} ${status}`,
    )
    .join(", ");
  const inactive = stringArray(why ?? {}, "inactiveEpics");
  const reasons = why
    ? [
        `No ready tasks. ${numberField(why, "tasks")} ${numberField(why, "tasks") === 1 ? "task" : "tasks"}${statuses ? `: ${statuses}` : ""}.`,
        ...(numberField(why, "blocked")
          ? [`${numberField(why, "blocked")} blocked by an unresolved blocker.`]
          : []),
        ...(inactive.length
          ? [
              `Epics not active: ${inactive.map((id) => `@epic.${escapeTerminalControls(id)}`).join(", ")}.`,
            ]
          : []),
      ]
    : ["No ready tasks."];
  return reasons;
}

/**
 * The human text of a query result; a list of rows stops at the budget, then says how many it left out.
 */
export function renderWorkflowQueryHuman(
  request: WorkflowQueryRequest,
  value: unknown,
  budget: RowBudget = everyRow,
): string {
  const data = Schema.decodeUnknownSync(Schema.JsonObject)(value);
  if (request.op === "query.references") {
    const lines = [
      `${escapeTerminalControls(stringField(data, "reference"))} ${escapeTerminalControls(stringField(data, "filePath"))}`,
    ];
    let room = textRows(budget);
    let left = 0;
    for (const [label, key] of [
      ["Incoming", "incoming"],
      ["Outgoing", "outgoing"],
    ] as const) {
      lines.push(`${label}:`);
      const links = data[key];
      if (!Array.isArray(links) || links.length === 0) lines.push("  None.");
      else {
        const shown = links.slice(0, room);
        room -= shown.length;
        left += links.length - shown.length;
        for (const link of shown) {
          const value = record(link);
          if (value)
            lines.push(
              `  ${escapeTerminalControls(stringField(value, "sourcePath"))}:${numberField(value, "line")} ${stringField(value, "kind")} -> ${escapeTerminalControls(stringField(value, "target"))}`,
            );
        }
      }
    }
    if (left > 0) lines.push(`… and ${left} more (--limit N or --all)`);
    return `${lines.join("\n")}\n`;
  }
  if (request.op === "query.list") {
    const field =
      request.input.kind === "task"
        ? "tasks"
        : request.input.kind === "spec"
          ? "specs"
          : "epics";
    const rows = data[field];
    if (!Array.isArray(rows) || rows.length === 0) {
      const why = record(data.why);
      if (why) return `${noReadyLines(why).join("\n")}\n`;
      return request.input.kind === "task"
        ? "No tasks found.\n"
        : request.input.kind === "spec"
          ? "No specs found.\n"
          : "No epics found.\n";
    }
    const lines = cutRows(
      rows.flatMap((row) => {
        const value = record(row);
        if (!value) return [];
        return request.input.kind === "task"
          ? [
              [
                humanTaskLine(value, 0, true),
                ...(request.input.blocked
                  ? [
                      `  Blocked by: ${stringArray(
                        record(value.readiness) ?? {},
                        "unresolvedBlockers",
                      )
                        .map(escapeTerminalControls)
                        .join(", ")}`,
                    ]
                  : []),
              ].join("\n"),
            ]
          : request.input.kind === "spec"
            ? [humanSpecLine(value)]
            : [humanEpicLine(value)];
      }),
      budget,
    );
    const noun =
      request.input.kind === "task"
        ? ["task", "tasks"]
        : request.input.kind === "spec"
          ? ["Spec", "Specs"]
          : ["Epic", "Epics"];
    return `${[...lines, `Total: ${rows.length} ${rows.length === 1 ? noun[0] : noun[1]}.`].join("\n")}\n`;
  }

  if (request.op === "query.next") {
    const task = record(data.task);
    const inProgress = (
      Array.isArray(data.inProgress) ? data.inProgress : []
    ).flatMap((entry) => {
      const value = record(entry);
      return value ? [`In progress: ${humanTaskLine(value, 0, true)}`] : [];
    });
    if (task)
      return `${[...inProgress, humanTaskLine(task, 0, true)].join("\n")}\n`;
    return `${[...inProgress, ...noReadyLines(record(data.why))].join("\n")}\n`;
  }

  const lines: string[] = [];
  const task = record(data.task);
  const taskTree = record(data.tree);
  const epic = record(data.epic);
  const phase = record(data.phase);
  const spec = record(data.spec);
  const plan = record(data.plan);
  const proseItems = Array.isArray(data.items) ? data.items : undefined;
  if (proseItems)
    return `${(proseItems.length === 0
      ? ["no tagged items"]
      : proseItems.flatMap((entry) => {
          const row = record(entry);
          return row
            ? [
                escapeTerminalControls(
                  `${itemRow({
                    address: stringField(row, "address"),
                    verb: stringField(row, "verb"),
                    ...(typeof row.judge === "string"
                      ? { judge: row.judge }
                      : {}),
                    date: stringField(row, "date"),
                    ...(typeof row.detail === "string"
                      ? { detail: row.detail }
                      : {}),
                    text: stringField(row, "text"),
                  })}  (${stringField(row, "filePath")}:${jsonScalar(row.line)})`,
                ),
              ]
            : [];
        })
    ).join("\n")}\n`;
  const item = record(data.item);
  if (item)
    return `${[
      escapeTerminalControls(
        `${stringField(item, "id")} ${stringField(item, "filePath")}:${jsonScalar(item.line)}`,
      ),
      ...stringField(item, "text")
        .split("\n")
        .map((line) => (line ? `  ${escapeTerminalControls(line)}` : "")),
    ].join("\n")}\n`;
  if (plan) return `${humanPlan(plan).join("\n")}\n`;
  if (spec)
    return `${[humanSpecLine(spec), ...humanSpecFields(spec)].join("\n")}\n`;
  const tree = taskTree;
  if (task && request.input.why) {
    lines.push(humanTaskLine(task));
    lines.push(...humanReferenceLines(task, 2));
    const readiness = record(task.readiness);
    if (readiness) {
      lines.push(`  Ready: ${readiness.ready ? "yes" : "no"}`);
      const reasons = stringArray(readiness, "reasons");
      if (reasons.length) lines.push(`  Reasons: ${reasons.join(", ")}`);
      const blockers = stringArray(readiness, "unresolvedBlockers");
      if (blockers.length)
        lines.push(`  Unresolved blockers: ${blockers.join(", ")}`);
    }
  } else if (task) {
    lines.push(humanTaskLine(task, 0, true));
    lines.push(...humanTaskDetail(task, 2));
  } else if (tree && request.input.reference.startsWith("@task.")) {
    lines.push(...renderTaskTree(tree, 0));
  } else if (epic || (tree && "phases" in tree)) {
    const epicValue = epic ?? tree;
    if (epicValue) {
      lines.push(humanEpicLine(epicValue));
      lines.push(...humanReferenceLines(epicValue, 2));
      if (!tree) {
        const description = stringField(epicValue, "description");
        if (description)
          lines.push(...humanBlock("Description", description, 2));
        for (const [label, key] of [
          ["Skill", "skill"],
          ["Run", "run"],
          ["Instructions", "instructions"],
          ["Cadence", "cadence"],
          ["Stops", "stops"],
        ] as const) {
          const text = stringField(epicValue, key);
          if (!text) continue;
          lines.push(
            ...(text.includes("\n") || label !== "Skill"
              ? humanBlock(label, text, 2)
              : [`  ${label}: ${escapeTerminalControls(text)}`]),
          );
        }
        const notes = request.input.notes ?? 3;
        lines.push(
          ...humanEntries(
            "Notes",
            epicValue.notes,
            2,
            notes === "all" ? undefined : notes,
          ),
        );
      }
    }
    const progress = progressHumanLine(record(data.progress));
    if (progress) lines.push(progress);
    if (tree && Array.isArray(tree.phases)) {
      for (const phaseValue of tree.phases) {
        const phaseRecord = record(phaseValue);
        if (!phaseRecord) continue;
        lines.push(`  ${humanPhaseLine(phaseRecord)}`);
        const tasks = phaseRecord.tasks;
        if (Array.isArray(tasks)) {
          for (const taskValue of tasks) {
            const taskRecord = record(taskValue);
            if (!taskRecord) continue;
            lines.push(`    ${humanTaskLine(taskRecord)}`);
            lines.push(...humanReferenceLines(taskRecord, 6));
          }
        }
      }
    }
  } else if (phase || (tree && "kind" in tree)) {
    const phaseValue = phase ?? tree;
    if (phaseValue) {
      lines.push(humanPhaseLine(phaseValue));
      const description = stringField(phaseValue, "description");
      if (description) lines.push(...humanBlock("Description", description, 2));
      lines.push(...humanEntries("Comments", phaseValue.comments, 2));
    }
    const progress = progressHumanLine(record(data.progress));
    if (progress) lines.push(progress);
    if (request.input.tree) {
      const tasks = tree?.tasks ?? data.tasks;
      if (Array.isArray(tasks)) {
        for (const taskValue of tasks) {
          const taskRecord = record(taskValue);
          if (!taskRecord) continue;
          lines.push(`  ${humanTaskLine(taskRecord)}`);
          lines.push(...humanReferenceLines(taskRecord, 4));
        }
      }
    }
  }
  return `${lines.join("\n")}\n`;
}
