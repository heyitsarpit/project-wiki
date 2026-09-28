import { resolve } from "node:path";

import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";

import { checkRepositoryWithDiscovery } from "../../repository-check.js";
import type { CheckedRepositorySnapshot } from "../../repository-check.js";
import {
  getEpicProgressDetail,
  getPhaseProgressDetail,
  getTaskReadinessDetail,
  getTaskReadinessSummaries,
} from "../../repository-graph.js";
import type {
  TaskReadiness,
  TaskReadinessReason,
  TaskReadinessSummary,
  TaskProgress,
} from "../../repository-graph.js";
import { compareRepositoryText } from "../../repository-order.js";
import type {
  RepositoryDiagnostic,
  RepositoryDiscovery,
} from "../../repository.js";
import type {
  EpicModel,
  PhaseTasksModel,
  TaskModel,
} from "../../workflow-artifacts.js";
import {
  usageError,
  versionOrHelp,
  workflow,
  writeHelpResult,
  writeWorkflowResult,
} from "../context.js";
import type { CliExecutionState, WorkflowOptions } from "../context.js";

export const queryUsage =
  "Usage: workflow query <list|show|next> ...\n" +
  "List: workflow query list <task|epic> [filters]\n" +
  "Show: workflow query show <@task.Epic.T1|@epic.Epic|@phase.Epic.P1> [--tree|--why]\n" +
  "Next: workflow query next [--epic <id>]\n";

export const queryListUsage =
  "Usage: workflow query list <task|epic> [--text <text>] [--status <status>] [--epic <id>] [--phase <id>] [--assignee <name>] [--priority <low|medium|high|max>] [--label <label>] [--ready|--blocked]\n";
export const queryShowUsage =
  "Usage: workflow query show <@task.Epic.T1|@epic.Epic|@phase.Epic.P1> [--tree|--why]\n";
export const queryNextUsage = "Usage: workflow query next [--epic <id>]\n";

interface TaskRecord {
  readonly epicId: string;
  readonly phaseId: string;
  readonly filePath: string;
  readonly task: TaskModel;
}

interface QueryOutput {
  readonly data: Readonly<Record<string, unknown>>;
  readonly human: string;
  readonly ok?: boolean;
  readonly error?: string;
}

interface ReadinessProjection {
  readonly ready: boolean;
  readonly reasons: readonly TaskReadinessReason[];
  readonly unresolvedBlockers?: readonly string[];
}

type QueryBuild = (
  checked: CheckedRepositorySnapshot,
  discovery: RepositoryDiscovery,
) => QueryOutput;

function optionalStringFlag(name: string) {
  return Flag.string(name).pipe(
    Flag.atMost(1),
    Flag.map((values) => Option.fromNullishOr(values[0])),
  );
}

function switchFlag(name: string) {
  return Flag.boolean(name).pipe(
    Flag.atMost(1),
    Flag.map((values) => values.length > 0),
  );
}

function queryRoot(
  options: WorkflowOptions,
  state: CliExecutionState,
): string | undefined {
  const root = Option.getOrUndefined(options.root);
  if (root === "") {
    state.exitCode = usageError(
      "--root requires a directory path.",
      queryUsage,
    );
    return undefined;
  }
  return resolve(root ?? process.cwd());
}

function escapeTerminalControls(value: string): string {
  return Array.from(value, (character) => {
    const codePoint = character.codePointAt(0)!;
    return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)
      ? `\\u${codePoint.toString(16).padStart(4, "0")}`
      : character;
  }).join("");
}

function renderDiagnostics(
  diagnostics: readonly RepositoryDiagnostic[],
): string {
  return diagnostics.length
    ? `Repository check found ${diagnostics.length} ${diagnostics.length === 1 ? "diagnostic" : "diagnostics"}:\n${diagnostics
        .map(
          ({ filePath, line, code, message }) =>
            `${escapeTerminalControls(filePath)}:${line}: ${escapeTerminalControls(code)}: ${escapeTerminalControls(message)}`,
        )
        .join("\n")}\n`
    : "Repository is valid.\n";
}

/** Check once before building output so invalid repositories never produce partial rows. */
function runQuery(
  root: string,
  command: string,
  options: WorkflowOptions,
  state: CliExecutionState,
  build: QueryBuild,
): Effect.Effect<void> {
  return Effect.tryPromise({
    try: async () => {
      const checked = await checkRepositoryWithDiscovery(root);
      if (!checked.result.ok) {
        return {
          kind: "invalid" as const,
          diagnostics: checked.result.diagnostics,
        };
      }
      return {
        kind: "query" as const,
        output: build(checked, checked.discovery),
      };
    },
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onFailure: (error) => {
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`,
        );
        state.exitCode = 1;
      },
      onSuccess: (result) => {
        if (result.kind === "invalid") {
          writeWorkflowResult(
            { ok: false, command, root, diagnostics: result.diagnostics },
            {
              json: options.json,
              human: renderDiagnostics(result.diagnostics),
            },
          );
          state.exitCode = 1;
          return;
        }
        const { output } = result;
        writeWorkflowResult(
          {
            ok: output.ok ?? true,
            command,
            root,
            ...output.data,
            ...(output.error ? { error: output.error } : {}),
          },
          { json: options.json, human: output.human },
        );
        state.exitCode = output.ok === false ? 1 : 0;
      },
    }),
  );
}

function compareNaturalId(left: string, right: string): number {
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
  return discovery.phases
    .flatMap(({ path, model }) =>
      model.tasks.map((task) => ({
        epicId: model.epicId,
        phaseId: model.id,
        filePath: path,
        task,
      })),
    )
    .sort(
      (left, right) =>
        compareRepositoryText(left.epicId, right.epicId) ||
        compareNaturalId(left.phaseId, right.phaseId) ||
        compareNaturalId(left.task.id, right.task.id) ||
        compareRepositoryText(left.filePath, right.filePath),
    );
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

function projectTask(record: TaskRecord, readiness?: ReadinessProjection) {
  return {
    id: record.task.id,
    epicId: record.epicId,
    phaseId: record.phaseId,
    filePath: record.filePath,
    title: record.task.title,
    status: record.task.status,
    priority: record.task.priority,
    ...(record.task.assignee ? { assignee: record.task.assignee } : {}),
    ...(record.task.workType ? { workType: record.task.workType } : {}),
    labels: record.task.labels,
    ...(record.task.deferUntil ? { deferUntil: record.task.deferUntil } : {}),
    ...(record.task.description
      ? { description: record.task.description }
      : {}),
    parent: record.task.parent.map(({ value }) => value),
    blockedBy: record.task.blockedBy.map(({ value }) => value),
    derivesFrom: record.task.derivesFrom.map(({ value }) => value),
    satisfies: record.task.satisfies.map(({ value }) => value),
    ...(readiness ? { readiness: projectReadiness(readiness) } : {}),
  };
}

function referenceHumanLines(
  label: string,
  references: readonly { readonly value: string }[],
  indent: number,
): string[] {
  if (!references.length) return [];
  return [
    `${" ".repeat(indent)}${label}: ${references
      .map(({ value }) => escapeTerminalControls(value))
      .join(", ")}`,
  ];
}

function taskReferenceHumanLines(record: TaskRecord, indent: number): string[] {
  return [
    ...referenceHumanLines("Parent", record.task.parent, indent),
    ...referenceHumanLines("Blocked by", record.task.blockedBy, indent),
    ...referenceHumanLines("Derived from", record.task.derivesFrom, indent),
    ...referenceHumanLines("Satisfies", record.task.satisfies, indent),
  ];
}

function epicReferenceHumanLines(epic: EpicModel, indent: number): string[] {
  return [
    ...referenceHumanLines("Blocked by", epic.blockedBy, indent),
    ...referenceHumanLines("Derived from", epic.derivesFrom, indent),
  ];
}

function taskHumanLine(record: TaskRecord, indent = 0): string {
  return `${" ".repeat(indent)}${taskKey(record)} [${escapeTerminalControls(record.task.status)} ${escapeTerminalControls(record.task.priority)}] ${escapeTerminalControls(record.task.title)}`;
}

function epicHumanLine(epic: EpicModel): string {
  return `@epic.${epic.id} [${escapeTerminalControls(epic.status)}] ${escapeTerminalControls(epic.title)}`;
}

function phaseHumanLine(phase: PhaseTasksModel): string {
  return `@phase.${phase.epicId}.${phase.id} ${escapeTerminalControls(phase.title)}`;
}

function projectEpic(epic: EpicModel) {
  return {
    kind: "epic" as const,
    id: epic.id,
    title: epic.title,
    status: epic.status,
    ...(epic.description ? { description: epic.description } : {}),
    blockedBy: epic.blockedBy.map(({ value }) => value),
    derivesFrom: epic.derivesFrom.map(({ value }) => value),
  };
}

function projectPhase(phase: PhaseTasksModel) {
  return {
    kind: "phase-tasks" as const,
    id: phase.id,
    epicId: phase.epicId,
    title: phase.title,
  };
}

function progressHumanLine(progress: TaskProgress): string {
  const statuses = Object.entries(progress.statusCounts)
    .sort(([left], [right]) => compareRepositoryText(left, right))
    .map(([status, count]) => `${status}=${count}`)
    .join(", ");
  return `Progress: ${progress.totalLeafTasks} leaf tasks; ${progress.unfinishedLeafTasks} unfinished, ${progress.finishedLeafTasks} finished, ${progress.tombstoneLeafTasks} tombstones${statuses ? `; ${statuses}` : ""}`;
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
): { readonly tree: TaskTreeNode; readonly humanLines: readonly string[] } {
  const tree = { ...projectTask(root), children: [] } as TaskTreeNode;
  const visited = new Set([taskIdentity(root.epicId, root.task.id)]);
  const stack = [{ record: root, node: tree, indent: 0 }];
  const humanLines: string[] = [];
  while (stack.length) {
    const current = stack.pop()!;
    humanLines.push(taskHumanLine(current.record, current.indent));
    humanLines.push(
      ...taskReferenceHumanLines(current.record, current.indent + 2),
    );
    const children =
      childrenByTask.get(
        taskIdentity(current.record.epicId, current.record.task.id),
      ) ?? [];
    const pendingChildren: Array<{
      readonly record: TaskRecord;
      readonly node: TaskTreeNode;
      readonly indent: number;
    }> = [];
    for (const child of children) {
      const identity = taskIdentity(child.epicId, child.task.id);
      if (visited.has(identity)) continue;
      visited.add(identity);
      const childNode = { ...projectTask(child), children: [] } as TaskTreeNode;
      current.node.children.push(childNode);
      pendingChildren.push({
        record: child,
        node: childNode,
        indent: current.indent + 2,
      });
    }
    for (let index = pendingChildren.length - 1; index >= 0; index -= 1) {
      stack.push(pendingChildren[index]!);
    }
  }
  return { tree, humanLines };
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

function listHandler(
  input: {
    readonly kind: Option.Option<string>;
    readonly text: Option.Option<string>;
    readonly status: Option.Option<string>;
    readonly epic: Option.Option<string>;
    readonly phase: Option.Option<string>;
    readonly assignee: Option.Option<string>;
    readonly priority: Option.Option<string>;
    readonly label: Option.Option<string>;
    readonly ready: boolean;
    readonly blocked: boolean;
  },
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        {
          ok: true,
          command: "query list help",
          usage: queryListUsage.trimEnd(),
        },
        options,
        queryListUsage,
      );
    })
  ) {
    return Effect.void;
  }

  const kind = Option.getOrUndefined(input.kind);
  if (kind !== "task" && kind !== "epic") {
    return Effect.sync(() => {
      state.exitCode = usageError(
        kind === undefined
          ? queryListUsage.trimEnd()
          : `Unsupported query list kind: ${kind}`,
        kind === undefined ? queryUsage : queryListUsage,
      );
    });
  }
  if (kind === "epic" && (input.ready || input.blocked)) {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--ready and --blocked require task listing.",
        queryListUsage,
      );
    });
  }
  if (kind === "task" && input.ready && input.blocked) {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--ready and --blocked cannot be combined.",
        queryListUsage,
      );
    });
  }
  if (
    kind === "epic" &&
    [input.phase, input.assignee, input.priority, input.label].some((value) =>
      Option.isSome(value),
    )
  ) {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--phase, --assignee, --priority, and --label require task listing.",
        queryListUsage,
      );
    });
  }
  const root = queryRoot(options, state);
  if (!root) return Effect.void;

  const text = Option.getOrUndefined(input.text)?.toLowerCase();
  const status = Option.getOrUndefined(input.status);
  const epicFilter = Option.getOrUndefined(input.epic);
  const phaseFilter = Option.getOrUndefined(input.phase);
  const assignee = Option.getOrUndefined(input.assignee);
  const priority = Option.getOrUndefined(input.priority);
  const label = Option.getOrUndefined(input.label);

  return runQuery(root, "query list", options, state, (checked, discovery) => {
    if (kind === "epic") {
      const epics = discovery.epics
        .map(({ model }) => model)
        .filter((epic) => !epicFilter || epic.id === epicFilter)
        .filter((epic) => !status || epic.status === status)
        .filter(
          (epic) =>
            !text ||
            `${epic.id} ${epic.title} ${epic.description ?? ""}`
              .toLowerCase()
              .includes(text),
        )
        .sort((left, right) => compareRepositoryText(left.id, right.id))
        .map(projectEpic);
      return {
        data: { epics },
        human: epics.length
          ? `${epics
              .map(
                ({ id, status: epicStatus, title }) =>
                  `@epic.${id} [${epicStatus}] ${escapeTerminalControls(title)}`,
              )
              .join("\n")}\n`
          : "No epics found.\n",
      };
    }

    const records = taskRecords(discovery);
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
    const tasks: Record<string, unknown>[] = [];
    const selected: TaskRecord[] = [];
    for (const record of records) {
      const task = record.task;
      const searchable =
        `${task.id} ${task.title} ${task.description ?? ""}`.toLowerCase();
      if (text && !searchable.includes(text)) continue;
      if (status && task.status !== status) continue;
      if (epicFilter && record.epicId !== epicFilter) continue;
      if (phaseFilter && record.phaseId !== phaseFilter) continue;
      if (assignee && task.assignee !== assignee) continue;
      if (priority && task.priority !== priority) continue;
      if (label && !task.labels.includes(label)) continue;

      const readiness = readinessByTask?.get(
        taskIdentity(record.epicId, task.id),
      );
      if (readinessByTask && !readiness) {
        throw new Error(
          `Task ${taskKey(record)} disappeared during readiness query.`,
        );
      }
      if (input.ready && !readiness?.ready) continue;
      if (input.blocked && !readiness?.blocked) continue;
      tasks.push(projectTask(record, readiness));
      selected.push(record);
    }
    return {
      data: { tasks },
      human: tasks.length
        ? `${selected.map((record) => taskHumanLine(record)).join("\n")}\n`
        : "No tasks found.\n",
    };
  });
}

type ShowSelector =
  | { readonly kind: "task"; readonly epicId: string; readonly id: string }
  | { readonly kind: "epic"; readonly id: string }
  | { readonly kind: "phase"; readonly epicId: string; readonly id: string };

function parseShowSelector(value: string): ShowSelector | undefined {
  const identifier = "([A-Za-z][A-Za-z0-9_-]*)";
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

function showHandler(
  input: {
    readonly reference: Option.Option<string>;
    readonly tree: boolean;
    readonly why: boolean;
  },
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        {
          ok: true,
          command: "query show help",
          usage: queryShowUsage.trimEnd(),
        },
        options,
        queryShowUsage,
      );
    })
  ) {
    return Effect.void;
  }

  const reference = Option.getOrUndefined(input.reference);
  if (!reference) {
    return Effect.sync(() => {
      state.exitCode = usageError(queryShowUsage.trimEnd(), queryUsage);
    });
  }
  if (input.tree && input.why) {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--tree and --why cannot be combined.",
        queryShowUsage,
      );
    });
  }
  const selector = parseShowSelector(reference);
  if (!selector) {
    return Effect.sync(() => {
      state.exitCode = usageError(
        `Invalid query reference: ${reference}`,
        queryShowUsage,
      );
    });
  }
  if (input.why && selector.kind !== "task") {
    return Effect.sync(() => {
      state.exitCode = usageError(
        "--why requires a task reference.",
        queryShowUsage,
      );
    });
  }
  const root = queryRoot(options, state);
  if (!root) return Effect.void;

  return runQuery(root, "query show", options, state, (checked, discovery) => {
    if (selector.kind === "task") {
      const records = taskRecords(discovery);
      const selected = records.find(
        (record) =>
          record.epicId === selector.epicId && record.task.id === selector.id,
      );
      if (!selected) {
        const error = `Task reference ${reference} does not resolve.`;
        return { ok: false, error, data: {}, human: `${error}\n` };
      }
      const readiness = input.why
        ? readinessForTask(checked, selected)
        : undefined;
      const record = projectTask(selected, readiness);
      if (input.tree) {
        const subtree = taskSubtree(selected, buildChildrenByTask(records));
        return {
          data: { tree: subtree.tree },
          human: `${subtree.humanLines.join("\n")}\n`,
        };
      }
      const humanLines = [
        taskHumanLine(selected),
        ...taskReferenceHumanLines(selected, 2),
      ];
      if (readiness) {
        humanLines.push(`  Ready: ${readiness.ready ? "yes" : "no"}`);
        if (readiness.reasons.length)
          humanLines.push(`  Reasons: ${readiness.reasons.join(", ")}`);
        if (readiness.unresolvedBlockers.length) {
          humanLines.push(
            `  Unresolved blockers: ${readiness.unresolvedBlockers.join(", ")}`,
          );
        }
      }
      return { data: { task: record }, human: `${humanLines.join("\n")}\n` };
    }

    if (selector.kind === "epic") {
      const epic = discovery.epics.find(
        ({ model }) => model.id === selector.id,
      )?.model;
      if (!epic) {
        const error = `Epic reference @epic.${selector.id} does not resolve.`;
        return { ok: false, error, data: {}, human: `${error}\n` };
      }
      const progress = getEpicProgressDetail(checked, epic.id);
      const phases = discovery.phases
        .filter(({ model }) => model.epicId === epic.id)
        .map(({ model }) => model)
        .sort((left, right) => compareNaturalId(left.id, right.id));
      const tree = {
        ...projectEpic(epic),
        phases: phases.map((phase) => ({
          ...projectPhase(phase),
          tasks: phase.tasks
            .map((task) => ({
              epicId: phase.epicId,
              phaseId: phase.id,
              filePath: phase.filePath,
              task,
            }))
            .sort((left, right) =>
              compareNaturalId(left.task.id, right.task.id),
            )
            .map((record) => projectTask(record)),
        })),
      };
      const humanLines = [
        epicHumanLine(epic),
        ...epicReferenceHumanLines(epic, 2),
      ];
      if (progress) humanLines.push(progressHumanLine(progress));
      if (input.tree) {
        for (const phase of phases) {
          humanLines.push(`  ${phaseHumanLine(phase)}`);
          for (const task of phase.tasks
            .slice()
            .sort((left, right) => compareNaturalId(left.id, right.id))) {
            humanLines.push(
              `    ${taskHumanLine({ epicId: phase.epicId, phaseId: phase.id, filePath: phase.filePath, task })}`,
            );
            humanLines.push(
              ...taskReferenceHumanLines(
                {
                  epicId: phase.epicId,
                  phaseId: phase.id,
                  filePath: phase.filePath,
                  task,
                },
                6,
              ),
            );
          }
        }
      }
      return {
        data: input.tree
          ? { tree, progress }
          : { epic: projectEpic(epic), progress },
        human: `${humanLines.join("\n")}\n`,
      };
    }

    const phaseArtifact = discovery.phases.find(
      ({ model }) =>
        model.epicId === selector.epicId && model.id === selector.id,
    );
    if (!phaseArtifact) {
      const error = `Phase reference @phase.${selector.epicId}.${selector.id} does not resolve.`;
      return { ok: false, error, data: {}, human: `${error}\n` };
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
    const humanLines = [phaseHumanLine(phase)];
    if (progress) humanLines.push(progressHumanLine(progress));
    if (input.tree) {
      for (const record of records) {
        humanLines.push(`  ${taskHumanLine(record)}`);
        humanLines.push(...taskReferenceHumanLines(record, 4));
      }
    }
    return {
      data: input.tree
        ? { tree: { ...projectPhase(phase), tasks }, progress }
        : { phase: projectPhase(phase), progress, tasks },
      human: `${humanLines.join("\n")}\n`,
    };
  });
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

function nextHandler(
  input: { readonly epic: Option.Option<string> },
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        {
          ok: true,
          command: "query next help",
          usage: queryNextUsage.trimEnd(),
        },
        options,
        queryNextUsage,
      );
    })
  ) {
    return Effect.void;
  }
  const root = queryRoot(options, state);
  if (!root) return Effect.void;
  const epicFilter = Option.getOrUndefined(input.epic);
  return runQuery(root, "query next", options, state, (checked) => {
    const winner = getTaskReadinessSummaries(checked)
      .filter(
        (summary) =>
          summary.ready && (!epicFilter || summary.epicId === epicFilter),
      )
      .map(taskRecordFromSummary)
      .reduce<TaskRecord | undefined>(
        (selected, candidate) =>
          !selected || compareNextRecords(candidate, selected) < 0
            ? candidate
            : selected,
        undefined,
      );
    if (!winner) return { data: { task: null }, human: "No ready tasks.\n" };
    const readiness: ReadinessProjection = { ready: true, reasons: [] };
    return {
      data: { task: projectTask(winner, readiness) },
      human: `${taskHumanLine(winner)}\n`,
    };
  });
}

function queryRootHandler(
  options: WorkflowOptions,
  state: CliExecutionState,
): Effect.Effect<void> {
  if (
    versionOrHelp(options, state, () => {
      state.exitCode = writeHelpResult(
        {
          ok: true,
          command: "query help",
          subcommands: ["list", "show", "next"],
        },
        options,
        queryUsage,
      );
    })
  ) {
    return Effect.void;
  }
  return Effect.sync(() => {
    state.exitCode = usageError(undefined, queryUsage);
  });
}

export function makeQueryCommand(state: CliExecutionState) {
  const list = Command.make(
    "list",
    {
      kind: Argument.optional(Argument.string("kind")),
      text: optionalStringFlag("text"),
      status: optionalStringFlag("status"),
      epic: optionalStringFlag("epic"),
      phase: optionalStringFlag("phase"),
      assignee: optionalStringFlag("assignee"),
      priority: optionalStringFlag("priority"),
      label: optionalStringFlag("label"),
      ready: switchFlag("ready"),
      blocked: switchFlag("blocked"),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* listHandler(input, options, state);
      }),
  ).pipe(
    Command.withDescription("List workflow artifacts with optional filters."),
  );

  const show = Command.make(
    "show",
    {
      reference: Argument.optional(Argument.string("reference")),
      tree: switchFlag("tree"),
      why: switchFlag("why"),
    },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* showHandler(input, options, state);
      }),
  ).pipe(
    Command.withDescription(
      "Show a workflow artifact or task relationship tree.",
    ),
  );

  const next = Command.make(
    "next",
    { epic: optionalStringFlag("epic") },
    (input) =>
      Effect.gen(function* () {
        const options = yield* workflow;
        yield* nextHandler(input, options, state);
      }),
  ).pipe(
    Command.withDescription(
      "Show the next ready task by priority and task key.",
    ),
  );

  return Command.make("query", {}, () =>
    Effect.gen(function* () {
      const options = yield* workflow;
      yield* queryRootHandler(options, state);
    }),
  ).pipe(
    Command.withDescription("Query workflow artifacts and relationships."),
    Command.withSubcommands([list, show, next]),
  );
}
