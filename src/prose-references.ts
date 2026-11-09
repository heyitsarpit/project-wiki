import type {
  RepositoryDiagnostic,
  RepositoryDiscovery,
} from "./repository-discovery.js";
import {
  expandReferenceArraySyntax,
  parseQualifiedReference,
  parseReference,
  parseReferenceArray,
  type QualifiedReference,
  type ReferenceContext,
} from "./spec-references.js";

interface ProseText {
  readonly filePath: string;
  readonly line: number;
  readonly text: string;
  readonly context: ReferenceContext;
  readonly structuralLinesSkipped: boolean;
}

interface ProseTargets {
  readonly planObjects: ReadonlyMap<string, ReadonlySet<string>>;
  readonly specObjects: ReadonlyMap<string, ReadonlySet<string>>;
  readonly epics: ReadonlySet<string>;
  readonly tasks: ReadonlySet<string>;
}

const proseTokenPattern =
  /@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*\.\{[^{}]*\}|@[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)*/g;

const qualifiedPrefix = /^@(?:spec|plan|task|epic)\./;

function proseTargets(discovery: RepositoryDiscovery): ProseTargets {
  const planObjects = new Map<string, ReadonlySet<string>>();
  for (const { model } of discovery.plans) {
    if (planObjects.has(model.id)) continue;
    planObjects.set(
      model.id,
      new Set(
        [
          ...model.outcomes,
          ...model.decisions,
          ...model.constraints,
          ...model.questions,
          ...model.verification,
        ].map(({ id }) => id),
      ),
    );
  }
  const specObjects = new Map<string, ReadonlySet<string>>();
  for (const { model } of discovery.specs) {
    if (!model.name || specObjects.has(model.name)) continue;
    specObjects.set(
      model.name,
      new Set(model.declarations.map(({ id }) => id)),
    );
  }
  return {
    planObjects,
    specObjects,
    epics: new Set(discovery.epics.map(({ model }) => model.id)),
    tasks: new Set(
      discovery.phases.flatMap(({ model }) =>
        model.tasks.map((task) => `${model.epicId}.${task.id}`),
      ),
    ),
  };
}

function proseTexts(discovery: RepositoryDiscovery): ProseText[] {
  const texts: ProseText[] = [];
  const add = (
    filePath: string,
    line: number,
    context: ReferenceContext,
    text: string | undefined,
  ) => {
    if (text)
      texts.push({
        filePath,
        line,
        text,
        context,
        structuralLinesSkipped: false,
      });
  };
  for (const { path, model } of discovery.plans) {
    const context = { artifactKind: "plan", artifactId: model.id } as const;
    add(path, model.line, context, model.title);
    add(path, model.line, context, model.goal);
    for (const object of [
      ...model.outcomes,
      ...model.decisions,
      ...model.constraints,
      ...model.questions,
      ...model.verification,
    ]) {
      add(path, object.line, context, object.title);
      add(path, object.line, context, object.description);
    }
  }
  for (const { path, model } of discovery.epics) {
    const context = { artifactKind: "task", artifactId: model.id } as const;
    add(path, model.line, context, model.title);
    add(path, model.line, context, model.description);
    for (const text of [
      model.run,
      model.instructions,
      model.cadence,
      model.stops,
    ])
      add(path, model.line, context, text);
    for (const note of model.notes ?? [])
      add(path, note.line, context, note.text);
  }
  for (const { path, model } of discovery.phases) {
    const context = { artifactKind: "task", artifactId: model.epicId } as const;
    add(path, model.line, context, model.title);
    add(path, model.line, context, model.description);
    for (const comment of model.comments ?? [])
      add(path, comment.line, context, comment.text);
    for (const task of model.tasks) {
      add(path, task.line, context, task.title);
      add(path, task.line, context, task.description);
      add(path, task.line, context, task.acceptance);
      add(path, task.line, context, task.deletionReason);
      for (const comment of task.comments)
        add(path, comment.line, context, comment.text);
    }
  }
  for (const { path, model } of discovery.specs) {
    const context = { artifactKind: "spec", artifactId: model.name } as const;
    for (const line of model.lines)
      if (line.content.includes("@"))
        texts.push({
          filePath: path,
          line: line.number,
          text: line.content,
          context,
          structuralLinesSkipped: true,
        });
  }
  return texts;
}

function isStructuralLine(content: string): boolean {
  const trimmed = content.trim();
  const value = /^[A-Za-z][A-Za-z0-9_-]*\s+(.*)$/.exec(trimmed)?.[1] ?? trimmed;
  return (
    expandReferenceArraySyntax(value) !== undefined ||
    parseReference(value) !== undefined
  );
}

function withoutCodeSpans(text: string): string {
  let prose = text;
  const runs = [...text.matchAll(/`+/g)];
  for (let index = 0; index < runs.length; index += 1) {
    const start = runs[index]!;
    if (text[start.index - 1] === "\\") continue;
    const endIndex = runs.findIndex(
      (run, candidate) => candidate > index && run[0] === start[0],
    );
    if (endIndex < 0) continue;
    const end = runs[endIndex]!;
    const until = end.index + end[0].length;
    prose =
      prose.slice(0, start.index) +
      " ".repeat(until - start.index) +
      prose.slice(until);
    index = endIndex;
  }
  return prose;
}

function proseTokens(text: ProseText): string[] {
  const tokens: string[] = [];
  let fence: string | undefined;
  for (const line of text.text.split("\n")) {
    const fenceMatch = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1]!.startsWith(fence) &&
        !fenceMatch[2]!.trim()
      )
        fence = undefined;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1]!;
      continue;
    }
    if (text.structuralLinesSkipped && isStructuralLine(line)) continue;
    const prose = withoutCodeSpans(line);
    for (const match of prose.matchAll(proseTokenPattern)) {
      const before = prose[match.index - 1];
      if (before && /[\w@\\]/.test(before)) continue;
      tokens.push(match[0]);
    }
  }
  return tokens;
}

function resolves(
  reference: QualifiedReference,
  targets: ProseTargets,
): boolean {
  if (reference.artifactKind === "plan") {
    const objects = targets.planObjects.get(reference.artifactId);
    return (
      objects !== undefined &&
      (reference.objectId === undefined || objects.has(reference.objectId))
    );
  }
  if (reference.artifactKind === "task")
    return targets.tasks.has(`${reference.artifactId}.${reference.objectId}`);
  const objects = targets.specObjects.get(reference.artifactId);
  return (
    objects !== undefined &&
    (reference.objectId === undefined || objects.has(reference.objectId))
  );
}

function qualifiedTokenReferences(
  token: string,
  targets: ProseTargets,
): boolean | undefined {
  const epic = /^@epic\.([A-Za-z][A-Za-z0-9_-]*)$/.exec(token);
  if (epic) return targets.epics.has(epic[1]!);
  const spec = /^@spec\.([A-Za-z][A-Za-z0-9_-]*)$/.exec(token);
  if (spec) return targets.specObjects.has(spec[1]!);
  const references = token.includes("{")
    ? parseReferenceArray(token)
    : [parseQualifiedReference(token)].filter(
        (reference): reference is QualifiedReference => reference !== undefined,
      );
  if (!references?.length) return undefined;
  return references.every((reference) => resolves(reference, targets));
}

/**
 * Resolve the `@…` references written in prose: titles, descriptions,
 * acceptance, comments, notes, loop sections and Spec text.
 *
 * When to use: as part of full repository validation (`workflow check`),
 * after the structural relationship fields have been checked.
 *
 * Details: a token that starts with `@plan.`, `@spec.`, `@task.` or `@epic.`
 * must parse and resolve. A bare local token such as `@T7` or `@O2` is
 * checked only when it can bind to the artifact it is written in. Other
 * `@words`, fenced code and inline code spans are ignored. Spec lines whose
 * whole value is a reference or reference array are structural fields and
 * are left to the Spec validator. `skill:NAME` is a naming convention, not a
 * reference, and is never resolved.
 *
 * Gotchas: diagnostics point at the line of the record that owns the text
 * (the Task, comment, note or section heading), not the wrapped prose line.
 */
export function validateProseReferences(
  discovery: RepositoryDiscovery,
): RepositoryDiagnostic[] {
  const targets = proseTargets(discovery);
  const diagnostics: RepositoryDiagnostic[] = [];
  for (const text of proseTexts(discovery)) {
    const seen = new Set<string>();
    for (const token of proseTokens(text)) {
      if (seen.has(token)) continue;
      seen.add(token);
      const source = { filePath: text.filePath, line: text.line };
      if (qualifiedPrefix.test(token)) {
        const resolved = qualifiedTokenReferences(token, targets);
        if (resolved === undefined)
          diagnostics.push({
            ...source,
            code: "MALFORMED_PROSE_REFERENCE",
            message: `Prose reference ${token} is not a valid reference.`,
          });
        else if (!resolved)
          diagnostics.push({
            ...source,
            code: "UNRESOLVED_PROSE_REFERENCE",
            message: `Prose reference ${token} does not resolve.`,
          });
        continue;
      }
      const local = parseReference(token, text.context);
      if (local && !resolves(local, targets))
        diagnostics.push({
          ...source,
          code: "UNRESOLVED_PROSE_REFERENCE",
          message: `Prose reference ${token} does not resolve.`,
        });
    }
  }
  return diagnostics;
}
