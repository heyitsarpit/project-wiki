import {
  documentsOf,
  type DiscoveredArtifact,
  type RepositoryDiagnostic,
  type RepositoryDiscovery,
} from "./repository-discovery.js";
import type { MarkdownModel } from "./markdown-records.js";
import {
  expandReferenceArraySyntax,
  parseQualifiedReference,
  parseReference,
  parseReferenceArray,
  type QualifiedReference,
  type ReferenceContext,
} from "./spec-references.js";
import { epicLoopTextFields } from "./workflow-artifacts.js";
import { supersessions } from "./workflow-supersession.js";
import {
  closingLines,
  codeSpanRanges,
  hiddenRanges,
  fencedLines,
  maskedLines,
  slugCharacters,
  withoutCodeSpans,
} from "./markdown-scan.js";
import type {
  WorkflowPlanReference,
  WorkflowTaskReference,
} from "./workflow-schema.js";

/**
 * One link, stored where it is written: a relationship field or a token in prose.
 *
 * Details: `target` is canonical. Record links are fully qualified
 * (`@plan.Road.O1`, `@spec.Turn.I15`, `@task.V3.T7`, `@epic.V3`, `@spec.Turn`)
 * whatever the author wrote; `written` keeps the author's spelling. Code links
 * are `code:PATH`, `code:PATH#TEXT` or `code:PATH?` (a file not yet written);
 * skill links are `skill:NAME` or
 * `skill:NAME#heading-slug`; links to Markdown documents are `@<kind>.<name>`
 * and `@<kind>.<name>#slug`, with `kind: "document"` because whether the kind exists is the project's
 * config, not the text. A record token that does not parse is kept with
 * `malformed: true` and its written text as the target.
 */
export interface WorkflowLink {
  readonly filePath: string;
  readonly line: number;
  readonly target: string;
  readonly written: string;
  readonly via: string;
  readonly kind: "record" | "code" | "skill" | "document";
  readonly malformed?: true;
  /** A `@#slug` link to an item of the file it is written in. */
  readonly local?: true;
}

/** Where an addressable object is declared. */
export interface DeclaredObject {
  readonly id: string;
  readonly filePath: string;
  readonly line: number;
}

interface ProseText {
  readonly filePath: string;
  readonly line: number;
  readonly text: string;
  /** What bare local ids bind to; absent in a Markdown document, where they are prose. */
  readonly context?: ReferenceContext;
  /** What `@#slug` expands to: the document the text is written in. */
  readonly localPrefix?: string;
  readonly structuralLinesSkipped: boolean;
  /** A note or comment: the text is one item, with its timestamp. */
  readonly entry?: { readonly timestamp: string };
  /** The record a note or comment belongs to, as `wk show` names it: `@epic.E`, `@phase.E.P1` or `@task.E.T1`. */
  readonly owner?: string;
  /** An Epic note, in `epic.task` or `log.task`: its dangling links are warnings. */
  readonly note?: true;
  /** The file's physical lines, when known; links are then placed on the line they are written on. */
  readonly source?: SourceIndex;
  /** The text is the whole file in `source`, so its prose lines are the file's own masked lines. */
  readonly wholeSource?: true;
}

/** A file's physical lines with the same fence and code-span masking prose uses. */
interface SourceIndex {
  readonly lines: readonly string[];
  readonly fenced: readonly boolean[];
  readonly masked: readonly string[];
}

function sourceIndex(
  cache: Map<string, SourceIndex>,
  path: string,
  source: string | undefined,
): SourceIndex | undefined {
  if (source === undefined) return undefined;
  const cached = cache.get(path);
  if (cached) return cached;
  const lines = source.split("\n");
  const index = {
    lines,
    fenced: fencedLines(lines),
    masked: maskedLines(lines),
  };
  cache.set(path, index);
  return index;
}

const builtinKinds = "spec|plan|task|epic|phase";

const recordTokenPattern = new RegExp(
  [
    "@(?:spec|plan|task)\\.[A-Za-z][A-Za-z0-9_-]*\\.\\{[^{}]*\\}",
    `@(?!(?:${builtinKinds})\\.)[A-Za-z][A-Za-z0-9_-]*\\.[A-Za-z][A-Za-z0-9-]*(?:#[${slugCharacters}]+)?`,
    `@#[${slugCharacters}]+`,
    "@[A-Za-z][A-Za-z0-9_-]*(?:\\.[A-Za-z0-9][A-Za-z0-9_-]*)*",
  ].join("|"),
  "gu",
);
const documentTokenPattern = new RegExp(
  `^@(?!(?:${builtinKinds})\\.)[A-Za-z][A-Za-z0-9_-]*\\.[A-Za-z][A-Za-z0-9-]*(?:#[${slugCharacters}]+)?$`,
  "u",
);

const codeTokenPattern =
  /code:([A-Za-z0-9_./-]*[A-Za-z0-9_/-])(?:\?|(?::(\d+)\b)?(?:#([A-Za-z0-9_.$-]*[A-Za-z0-9_$-]))?)/g;

const skillTokenPattern = new RegExp(
  `skill:([a-z0-9][a-z0-9-]*[a-z0-9])(?:#([\\p{L}\\p{M}\\p{N}_](?:[${slugCharacters}]*[\\p{L}\\p{M}\\p{N}_])?))?`,
  "gu",
);

const qualifiedPrefix = /^@(?:spec|plan|task|epic)\./;

function planObjects(model: RepositoryDiscovery["plans"][number]["model"]) {
  return [
    ...model.outcomes,
    ...model.decisions,
    ...model.constraints,
    ...model.questions,
    ...model.verification,
  ];
}

/**
 * Every addressable object in the repository, by canonical id.
 *
 * When to use: to resolve record links, and to find objects nothing links to.
 *
 * Details: Plans and their outcomes, decisions, constraints, questions and
 * Verification targets; Epics; Tasks; Specs and their declared objects; Markdown documents
 * (`@kind.name`) and their tagged items (`@kind.name#slug`; in a file with no frontmatter,
 * `PATH#slug`). Phases are files, not link targets.
 */
export function declaredObjects(
  discovery: RepositoryDiscovery,
): ReadonlyMap<string, DeclaredObject> {
  const cached = declaredObjectsCache.get(discovery);
  if (cached) return cached;
  const objects = computeDeclaredObjects(discovery);
  declaredObjectsCache.set(discovery, objects);
  return objects;
}

const declaredObjectsCache = new WeakMap<
  RepositoryDiscovery,
  ReadonlyMap<string, DeclaredObject>
>();

function computeDeclaredObjects(
  discovery: RepositoryDiscovery,
): Map<string, DeclaredObject> {
  const objects = new Map<string, DeclaredObject>();
  const declare = (id: string, filePath: string, line: number) => {
    if (!objects.has(id)) objects.set(id, { id, filePath, line });
  };
  for (const { path, model } of discovery.plans) {
    declare(`@plan.${model.id}`, path, model.line);
    for (const object of planObjects(model))
      declare(`@plan.${model.id}.${object.id}`, path, object.line);
  }
  for (const { path, model } of discovery.epics)
    declare(`@epic.${model.id}`, path, model.line);
  for (const { path, model } of discovery.phases)
    for (const task of model.tasks)
      declare(`@task.${model.epicId}.${task.id}`, path, task.line);
  for (const { path, model } of discovery.specs) {
    if (!model.name) continue;
    const header = model.roots.find(({ content }) =>
      /^spec\s+/.test(content.trim()),
    );
    declare(`@spec.${model.name}`, path, header?.line ?? 1);
    for (const declaration of model.declarations)
      declare(`@spec.${model.name}.${declaration.id}`, path, declaration.line);
  }
  for (const { path, model } of documentsOf(discovery)) {
    const frontmatter = model.frontmatter;
    const prefix = frontmatter
      ? `@${frontmatter.kind}.${frontmatter.name}`
      : path;
    if (frontmatter) declare(prefix, path, frontmatter.line);
    for (const item of model.items)
      declare(`${prefix}#${item.slug}`, path, item.line);
  }
  return objects;
}

function canonical(reference: QualifiedReference): string {
  return `@${reference.artifactKind}.${reference.artifactId}${
    reference.objectId === undefined ? "" : `.${reference.objectId}`
  }`;
}

function planTarget(reference: WorkflowPlanReference): string {
  return `@plan.${reference.planId}${
    reference.objectId === undefined ? "" : `.${reference.objectId}`
  }`;
}

function taskTarget(reference: WorkflowTaskReference): string {
  return `@task.${reference.epicId}.${reference.taskId}`;
}

/**
 * Link extraction is a function of one artifact's own text, so each artifact's links are memoized by
 * the artifact object. An incremental update keeps unchanged artifact objects, so it re-extracts only
 * what changed.
 */
const structuralLinksByArtifact = new WeakMap<
  object,
  readonly WorkflowLink[]
>();

function structuralLinks(discovery: RepositoryDiscovery): WorkflowLink[] {
  return [
    ...supersessionLinks(discovery),
    ...discovery.epics.flatMap((artifact) =>
      memoizedByArtifact(structuralLinksByArtifact, artifact, () =>
        epicStructuralLinks(artifact),
      ),
    ),
    ...discovery.phases.flatMap((artifact) =>
      memoizedByArtifact(structuralLinksByArtifact, artifact, () =>
        phaseStructuralLinks(artifact),
      ),
    ),
    ...discovery.specs.flatMap((artifact) =>
      memoizedByArtifact(structuralLinksByArtifact, artifact, () =>
        specStructuralLinks(artifact),
      ),
    ),
  ];
}

function memoizedByArtifact<V>(
  cache: WeakMap<object, V>,
  artifact: object,
  compute: () => V,
): V {
  const cached = cache.get(artifact);
  if (cached !== undefined) return cached;
  const value = compute();
  cache.set(artifact, value);
  return value;
}

function structuralLink(
  filePath: string,
  line: number,
  via: string,
  target: string,
  written: string,
): WorkflowLink {
  return { filePath, line, target, written, via, kind: "record" };
}

function supersessionLinks(discovery: RepositoryDiscovery): WorkflowLink[] {
  return supersessions(discovery).map(({ filePath, line, target }) => ({
    filePath,
    line,
    target,
    written: target,
    via: "superseded_by",
    kind: /^@(?:spec|plan|task|epic|phase)\./.test(target)
      ? ("record" as const)
      : ("document" as const),
  }));
}

function epicStructuralLinks(
  artifact: RepositoryDiscovery["epics"][number],
): WorkflowLink[] {
  const { path, model } = artifact;
  const links: WorkflowLink[] = [];
  const add = (
    filePath: string,
    line: number,
    via: string,
    target: string,
    written: string,
  ) => links.push(structuralLink(filePath, line, via, target, written));
  for (const reference of model.derivesFrom)
    add(
      path,
      reference.line,
      "derives_from",
      planTarget(reference),
      reference.value,
    );
  for (const reference of model.blockedBy)
    add(
      path,
      reference.line,
      "blocked_by",
      taskTarget(reference),
      reference.value,
    );
  return links;
}

function phaseStructuralLinks(
  artifact: RepositoryDiscovery["phases"][number],
): WorkflowLink[] {
  const { path, model } = artifact;
  const links: WorkflowLink[] = [];
  const add = (
    filePath: string,
    line: number,
    via: string,
    target: string,
    written: string,
  ) => links.push(structuralLink(filePath, line, via, target, written));
  for (const task of model.tasks) {
    for (const [via, references] of [
      ["parent", task.parent],
      ["blocked_by", task.blockedBy],
    ] as const)
      for (const reference of references)
        add(path, reference.line, via, taskTarget(reference), reference.value);
    for (const blocker of task.blockedByItems ?? [])
      links.push({
        filePath: path,
        line: blocker.line,
        target: blocker.address,
        written: blocker.address,
        via: "blocked_by",
        kind: "document",
      });
    for (const [via, references] of [
      ["derives_from", task.derivesFrom],
      ["satisfies", task.satisfies],
    ] as const)
      for (const reference of references)
        add(path, reference.line, via, planTarget(reference), reference.value);
  }
  return links;
}

function specStructuralLinks(
  artifact: RepositoryDiscovery["specs"][number],
): WorkflowLink[] {
  const { path, model } = artifact;
  const links: WorkflowLink[] = [];
  const add = (
    filePath: string,
    line: number,
    via: string,
    target: string,
    written: string,
  ) => links.push(structuralLink(filePath, line, via, target, written));
  if (!model.name) return links;
  const derivesLine =
    model.roots.find(({ content }) => /^derives_from\b/.test(content.trim()))
      ?.line ?? 1;
  for (const value of model.header.derivesFrom) {
    const reference = parseQualifiedReference(value);
    if (reference)
      add(path, derivesLine, "derives_from", canonical(reference), value);
  }
  for (const reference of model.references) {
    const qualified = parseQualifiedReference(reference.target);
    add(
      path,
      reference.line,
      reference.field,
      qualified ? canonical(qualified) : `@spec.${model.name}.${reference.id}`,
      reference.target,
    );
  }
  return links;
}

/** The prose texts of one discovery and the links each holds, computed once per discovery. */
interface ProseIndex {
  readonly texts: readonly ProseText[];
  readonly links: readonly (readonly WorkflowLink[])[];
}

const proseIndexCache = new WeakMap<RepositoryDiscovery, ProseIndex>();
const proseByArtifact = new WeakMap<object, ProseIndex>();

function proseIndex(discovery: RepositoryDiscovery): ProseIndex {
  const cached = proseIndexCache.get(discovery);
  if (cached) return cached;
  const parts = [
    ...discovery.plans.map((artifact) =>
      memoizedByArtifact(proseByArtifact, artifact, () =>
        proseOfArtifact(planProseTexts(artifact)),
      ),
    ),
    ...discovery.epics.map((artifact) =>
      memoizedByArtifact(proseByArtifact, artifact, () =>
        proseOfArtifact(epicProseTexts(artifact)),
      ),
    ),
    ...discovery.logs.map((artifact) =>
      memoizedByArtifact(proseByArtifact, artifact, () =>
        proseOfArtifact(logProseTexts(artifact)),
      ),
    ),
    ...discovery.phases.map((artifact) =>
      memoizedByArtifact(proseByArtifact, artifact, () =>
        proseOfArtifact(phaseProseTexts(artifact)),
      ),
    ),
    ...discovery.specs.map((artifact) =>
      memoizedByArtifact(proseByArtifact, artifact, () =>
        proseOfArtifact(specProseTexts(artifact)),
      ),
    ),
    ...documentsOf(discovery).map((artifact) =>
      memoizedByArtifact(proseByArtifact, artifact, () =>
        proseOfArtifact(documentProseTexts(artifact)),
      ),
    ),
  ];
  const index = {
    texts: parts.flatMap((part) => part.texts),
    links: parts.flatMap((part) => part.links),
  };
  proseIndexCache.set(discovery, index);
  return index;
}

function proseOfArtifact(texts: readonly ProseText[]): ProseIndex {
  return { texts, links: texts.map(proseLinks) };
}

/** Prose texts of one artifact, each with its file's physical lines when the artifact has source. */
function textCollector(filePath: string, source: SourceIndex | undefined) {
  const texts: ProseText[] = [];
  const add = (
    line: number,
    context: ReferenceContext,
    text: string | undefined,
    note = false,
    entry?: { readonly timestamp: string },
    owner?: string,
  ) => {
    if (text)
      texts.push({
        filePath,
        line,
        text,
        context,
        structuralLinesSkipped: false,
        ...(note ? { note: true as const } : {}),
        ...(entry === undefined ? {} : { entry }),
        ...(owner === undefined ? {} : { owner }),
        ...(source === undefined ? {} : { source }),
      });
  };
  return { texts, add };
}

function planProseTexts(
  artifact: RepositoryDiscovery["plans"][number],
): ProseText[] {
  const { path, model, source: text } = artifact;
  const { texts, add } = textCollector(
    path,
    sourceIndex(new Map(), path, text),
  );
  const context = { artifactKind: "plan", artifactId: model.id } as const;
  add(model.line, context, model.title);
  add(model.line, context, model.goal);
  for (const object of planObjects(model)) {
    add(object.line, context, object.title);
    add(object.line, context, object.description);
  }
  return texts;
}

function epicProseTexts(
  artifact: RepositoryDiscovery["epics"][number],
): ProseText[] {
  const { path, model, source: text } = artifact;
  const { texts, add } = textCollector(
    path,
    sourceIndex(new Map(), path, text),
  );
  const context = { artifactKind: "task", artifactId: model.id } as const;
  add(model.line, context, model.title);
  add(model.line, context, model.description);
  for (const name of epicLoopTextFields) add(model.line, context, model[name]);
  for (const note of model.notes ?? [])
    add(note.line, context, note.text, true, note, `@epic.${model.id}`);
  return texts;
}

function logProseTexts(
  artifact: RepositoryDiscovery["logs"][number],
): ProseText[] {
  const { path, model, source: text } = artifact;
  const { texts, add } = textCollector(
    path,
    sourceIndex(new Map(), path, text),
  );
  const context = { artifactKind: "task", artifactId: model.epicId } as const;
  // A `.log` note's links must resolve (errors); a `log.task` note records what was true then (warnings).
  const isNote = !path.endsWith(".log");
  for (const note of model.notes)
    add(note.line, context, note.text, isNote, note, `@epic.${model.epicId}`);
  return texts;
}

function phaseProseTexts(
  artifact: RepositoryDiscovery["phases"][number],
): ProseText[] {
  const { path, model, source: text } = artifact;
  const { texts, add } = textCollector(
    path,
    sourceIndex(new Map(), path, text),
  );
  const context = { artifactKind: "task", artifactId: model.epicId } as const;
  add(model.line, context, model.title);
  add(model.line, context, model.description);
  for (const comment of model.comments ?? [])
    add(
      comment.line,
      context,
      comment.text,
      false,
      comment,
      `@phase.${model.epicId}.${model.id}`,
    );
  for (const task of model.tasks) {
    add(task.line, context, task.title);
    add(task.line, context, task.description);
    add(task.line, context, task.acceptance);
    add(task.line, context, task.deletionReason);
    for (const comment of task.comments)
      add(
        comment.line,
        context,
        comment.text,
        false,
        comment,
        `@task.${model.epicId}.${task.id}`,
      );
  }
  return texts;
}

/**
 * A Markdown document is one prose text: its whole file, frontmatter included, so a `supersedes` or
 * status link is read like any other. `@#slug` expands to the document's own address.
 */
function documentProseTexts(
  artifact: DiscoveredArtifact<MarkdownModel>,
): ProseText[] {
  const { path, model } = artifact;
  if (artifact.source === undefined) return [];
  // Line endings do not matter to a reader of prose: a fence closed by CRLF is still a fence.
  const source = artifact.source.replace(/\r\n/g, "\n");
  const frontmatter = model.frontmatter;
  return [
    {
      filePath: path,
      line: 1,
      text: source,
      structuralLinesSkipped: false,
      localPrefix: frontmatter
        ? `@${frontmatter.kind}.${frontmatter.name}`
        : path,
      source: sourceIndex(new Map(), path, source),
      wholeSource: true,
    },
  ];
}

/** Spec lines are prose without a physical-line index: the file's lines are not kept per Spec. */
function specProseTexts(
  artifact: RepositoryDiscovery["specs"][number],
): ProseText[] {
  const { path, model } = artifact;
  const context = { artifactKind: "spec", artifactId: model.name } as const;
  const texts: ProseText[] = [];
  for (const line of model.lines)
    if (
      /@|code:|skill:/.test(line.content) &&
      !/^superseded_by(?:\s|$)/.test(line.content)
    )
      texts.push({
        filePath: path,
        line: line.number,
        text: line.content,
        context,
        structuralLinesSkipped: true,
      });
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

function proseLines(text: ProseText): string[] {
  if (text.wholeSource && text.source)
    return text.source.masked.filter((_, index) => !text.source!.fenced[index]);
  const lines = text.text.split("\n");
  const fenced = fencedLines(lines);
  const masked = maskedLines(lines);
  return lines.flatMap((line, index) =>
    fenced[index] || (text.structuralLinesSkipped && isStructuralLine(line))
      ? []
      : [masked[index]!],
  );
}

/**
 * Replace `pattern` only where links are read: outside fenced code and inline
 * code spans, by the same rules as the link index.
 *
 * When to use: rewriting prose links after a rename, so code that merely
 * mentions an id is left byte for byte.
 */
export function replaceInProse(
  source: string,
  pattern: RegExp,
  replacement: string,
): string {
  const lines = source.split("\n");
  const fenced = fencedLines(lines);
  const closing = closingLines(lines);
  return lines
    .map((line, index) => {
      if (fenced[index]) return line;
      let output = "";
      let from = 0;
      for (const [start, end] of hiddenRanges(line, closing[index])) {
        output += line.slice(from, start).replace(pattern, replacement);
        output += line.slice(start, end);
        from = end;
      }
      return output + line.slice(from).replace(pattern, replacement);
    })
    .join("\n");
}

function startsToken(prose: string, index: number, also: RegExp): boolean {
  const before = prose[index - 1];
  return !before || !also.test(before);
}

/**
 * The record, code and skill link tokens written on one line, with their columns.
 *
 * When to use: placing an editor diagnostic on the link it is about rather than
 * on its whole line.
 *
 * Details: the same token patterns and boundaries as the link index; inline
 * code spans hold no links. The caller knows whether the line is fenced.
 */
export function proseLinkTokens(line: string): {
  readonly kind: WorkflowLink["kind"];
  readonly text: string;
  readonly start: number;
  readonly end: number;
}[] {
  const prose = withoutCodeSpans(line);
  return (
    [
      ["record", recordTokenPattern, /[\w@\\]/],
      ["code", codeTokenPattern, /[\w/-]/],
      ["skill", skillTokenPattern, /[\w-]/],
    ] as const
  )
    .flatMap(([kind, pattern, also]) =>
      [...prose.matchAll(pattern)]
        .filter((match) => startsToken(prose, match.index, also))
        .map((match) => ({
          kind,
          text: match[0],
          start: match.index,
          end: match.index + match[0].length,
        })),
    )
    .sort((left, right) => left.start - right.start);
}

/**
 * The physical line of each token of one text, in reading order.
 *
 * Details: the text starts at the first line at or after its owner that holds
 * its first words; each kind of token then advances through the file's
 * unfenced, code-span-free lines. A token that cannot be found keeps the
 * line of the previous one.
 */
function tokenLocator(text: ProseText) {
  const source = text.source;
  const first = text.text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0)
    // Prose wraps at any space, so only the first word is certain to share a line with the start.
    ?.split(/\s+/u)[0];
  let start: number | undefined;
  if (source && first)
    for (let index = text.line - 1; index < source.lines.length; index += 1)
      if (source.lines[index]!.includes(first.slice(0, 40))) {
        start = index;
        break;
      }
  const cursors = new Map<RegExp, { index: number; used: number }>();
  const memo = new Map<RegExp, Map<number, string[]>>();
  let last = start === undefined ? text.line : start + 1;
  const tokensOn = (pattern: RegExp, also: RegExp, index: number): string[] => {
    let byLine = memo.get(pattern);
    if (!byLine) memo.set(pattern, (byLine = new Map()));
    let tokens = byLine.get(index);
    if (!tokens) {
      const prose = source!.masked[index]!;
      tokens = [...prose.matchAll(pattern)]
        .filter((match) => startsToken(prose, match.index, also))
        .map((match) => match[0]);
      byLine.set(index, tokens);
    }
    return tokens;
  };
  return (pattern: RegExp, also: RegExp, written: string): number => {
    if (!source || start === undefined) return text.line;
    const cursor = cursors.get(pattern) ?? { index: start, used: 0 };
    for (let index = cursor.index; index < source.lines.length; index += 1) {
      if (source.fenced[index]) continue;
      const tokens = tokensOn(pattern, also, index);
      const skip = index === cursor.index ? cursor.used : 0;
      const found = tokens.findIndex(
        (token, at) => at >= skip && token === written,
      );
      if (found < 0) continue;
      cursors.set(pattern, { index, used: found + 1 });
      last = index + 1;
      return last;
    }
    return last;
  };
}

function recordLinks(
  text: ProseText,
  token: string,
  line: number,
): WorkflowLink[] {
  const base = {
    filePath: text.filePath,
    line,
    written: token,
    via: "prose",
    kind: "record" as const,
  };
  if (token.startsWith("@#"))
    return text.localPrefix === undefined
      ? []
      : [
          {
            ...base,
            kind: "document" as const,
            local: true as const,
            target: `${text.localPrefix}${token.slice(1)}`,
          },
        ];
  if (documentTokenPattern.test(token))
    return [{ ...base, kind: "document" as const, target: token }];
  if (qualifiedPrefix.test(token)) {
    if (/^@(?:epic|spec)\.[A-Za-z][A-Za-z0-9_-]*$/.test(token))
      return [{ ...base, target: token }];
    const references = token.includes("{")
      ? parseReferenceArray(token)
      : [parseQualifiedReference(token)].filter(
          (reference): reference is QualifiedReference =>
            reference !== undefined,
        );
    if (!references?.length)
      return [{ ...base, target: token, malformed: true }];
    return references.map((reference) => ({
      ...base,
      target: canonical(reference),
    }));
  }
  const local = text.context ? parseReference(token, text.context) : undefined;
  return local ? [{ ...base, target: canonical(local) }] : [];
}

function proseLinks(text: ProseText): WorkflowLink[] {
  const links: WorkflowLink[] = [];
  const locate = tokenLocator(text);
  for (const prose of proseLines(text)) {
    if (prose.includes("@"))
      for (const match of prose.matchAll(recordTokenPattern))
        if (startsToken(prose, match.index, /[\w@\\]/))
          links.push(
            ...recordLinks(
              text,
              match[0],
              locate(recordTokenPattern, /[\w@\\]/, match[0]),
            ),
          );
    if (prose.includes("code:"))
      for (const match of prose.matchAll(codeTokenPattern))
        if (startsToken(prose, match.index, /[\w/-]/))
          links.push({
            filePath: text.filePath,
            line: locate(codeTokenPattern, /[\w/-]/, match[0]),
            target: match[0],
            written: match[0],
            via: "prose",
            kind: "code",
          });
    if (prose.includes("skill:"))
      for (const match of prose.matchAll(skillTokenPattern))
        if (startsToken(prose, match.index, /[\w-]/))
          links.push({
            filePath: text.filePath,
            line: locate(skillTokenPattern, /[\w-]/, match[0]),
            target: match[0],
            written: match[0],
            via: "prose",
            kind: "skill",
          });
  }
  return links;
}

/**
 * Every link in the repository's records: relationship fields and prose.
 *
 * When to use: for `wk check`, `wk refs`, and `wk status`.
 * Links are stored once, where they are written; backlinks are derived from
 * this list and never stored.
 *
 * Details: prose is titles, Plan goals and object text, Epic descriptions,
 * loop sections and notes, phase descriptions and comments, Task text and
 * comments, and Spec lines. Fenced code and inline code spans are not prose.
 * A bare `@word` that is not a reference (`@policy-testing`, an e-mail) is not
 * a link; a bare local id is a link only when it can bind to the artifact it
 * is written in.
 */
export function workflowLinks(discovery: RepositoryDiscovery): WorkflowLink[] {
  return [...structuralLinks(discovery), ...proseIndex(discovery).links.flat()];
}

/**
 * The links written in one piece of prose that one object owns.
 *
 * When to use: the links of a single Task's text or a single note, where the
 * repository-wide {@link workflowLinks} cannot say which object wrote a link.
 *
 * Details: the same token rules as the link index. `line` is the owner's
 * line; with the file's `source`, each link is placed on its physical line.
 * Bare local ids bind to `context`.
 */
export function proseLinksIn(prose: {
  readonly filePath: string;
  readonly line: number;
  readonly text: string;
  readonly context: ReferenceContext;
  readonly source?: string;
}): WorkflowLink[] {
  const source = sourceIndex(new Map(), prose.filePath, prose.source);
  return proseLinks({
    filePath: prose.filePath,
    line: prose.line,
    text: prose.text,
    context: prose.context,
    structuralLinesSkipped: false,
    ...(source === undefined ? {} : { source }),
  });
}

/**
 * The notes and comments of the repository: each is one item when it carries a tag.
 *
 * When to use: reading the tags of `.log` and `.task` prose; a note's `line` is its `note` line and
 * `lines` are the physical lines of its text, found in the file's own lines.
 */
export function proseEntries(discovery: RepositoryDiscovery): {
  readonly filePath: string;
  readonly timestamp: string;
  readonly text: string;
  readonly line: number;
  readonly lines: readonly number[];
  readonly owner?: string;
}[] {
  return proseIndex(discovery).texts.flatMap((text) =>
    text.entry === undefined
      ? []
      : [
          {
            filePath: text.filePath,
            timestamp: text.entry.timestamp,
            text: text.text,
            line: text.line,
            lines: physicalLines(text),
            ...(text.owner === undefined ? {} : { owner: text.owner }),
          },
        ],
  );
}

const trimmedLinePositions = new WeakMap<
  readonly string[],
  Map<string, number[]>
>();

/** Each trimmed line of a file, with the ascending indexes where it occurs. Built once per file. */
function linePositions(source: readonly string[]): Map<string, number[]> {
  const cached = trimmedLinePositions.get(source);
  if (cached) return cached;
  const positions = new Map<string, number[]>();
  source.forEach((line, at) => {
    const key = line.trim();
    const list = positions.get(key);
    if (list) list.push(at);
    else positions.set(key, [at]);
  });
  trimmedLinePositions.set(source, positions);
  return positions;
}

/** The first index at or after `from` in an ascending list, or undefined. */
function firstAtOrAfter(indexes: readonly number[], from: number) {
  let low = 0;
  let high = indexes.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (indexes[middle]! < from) low = middle + 1;
    else high = middle;
  }
  return indexes[low];
}

/** The physical line (1-based) of each line of a text, searched forward from its owner's line. */
function physicalLines(text: ProseText): number[] {
  const lines = text.text.split("\n");
  const source = text.source?.lines;
  if (source === undefined) return lines.map((_, index) => text.line + index);
  const positions = linePositions(source);
  let cursor = text.line;
  return lines.map((line, index) => {
    const wanted = line.trim();
    const at =
      wanted === ""
        ? undefined
        : firstAtOrAfter(positions.get(wanted) ?? [], cursor);
    if (at === undefined) return Math.min(text.line + 1 + index, source.length);
    cursor = at + 1;
    return at + 1;
  });
}

/**
 * The links written in Epic notes, in `epic.task` or `log.task`.
 *
 * When to use: tombstone cleanup, where a Task a note links keeps its
 * tombstone, and telling a note's dangling links (warnings) from others.
 */
export function epicNoteLinks(discovery: RepositoryDiscovery): WorkflowLink[] {
  const { texts, links } = proseIndex(discovery);
  return texts.flatMap((text, index) => (text.note ? links[index]! : []));
}

/**
 * Resolve the record links written in prose, for `wk check`.
 *
 * Details: a token starting with `@plan.`, `@spec.`, `@task.` or `@epic.` must
 * parse (`MALFORMED_PROSE_REFERENCE`) and resolve (`UNRESOLVED_PROSE_REFERENCE`);
 * a bound local id must resolve. Code and skill links need the filesystem and
 * are checked at the repository edge. Relationship fields keep their own
 * diagnostics.
 *
 * Gotchas: diagnostics point at the physical line the token is written on.
 * Hand-built discoveries without source text fall back to the owning record's
 * line. Links in Epic notes are left out: there a dangling link is a warning
 * ({@link noteProseReferenceWarnings}), since a note records what was true
 * when it was written.
 */
export function validateProseReferences(
  discovery: RepositoryDiscovery,
): RepositoryDiagnostic[] {
  return proseReferenceDiagnostics(discovery, (text) => !text.note);
}

/**
 * The prose record links in Epic notes that are malformed or resolve to
 * nothing: warnings, never failures.
 *
 * When to use: `wk check` and `wk status` report them beside the
 * errors. A note is append-only history, so a link it holds may name an
 * object since removed.
 */
export function noteProseReferenceWarnings(
  discovery: RepositoryDiscovery,
): RepositoryDiagnostic[] {
  return proseReferenceDiagnostics(discovery, (text) => text.note === true);
}

function proseReferenceDiagnostics(
  discovery: RepositoryDiscovery,
  include: (text: ProseText) => boolean,
): RepositoryDiagnostic[] {
  const declared = declaredObjects(discovery);
  const diagnostics: RepositoryDiagnostic[] = [];
  const reported = new Set<string>();
  const { texts, links } = proseIndex(discovery);
  for (const link of texts.flatMap((text, index) =>
    include(text) ? links[index]! : [],
  )) {
    if (link.kind !== "record") continue;
    if (!link.malformed && declared.has(link.target)) continue;
    const key = `${link.filePath}\u0000${link.line}\u0000${link.written}`;
    if (reported.has(key)) continue;
    reported.add(key);
    diagnostics.push({
      filePath: link.filePath,
      line: link.line,
      ...(link.malformed
        ? {
            code: "MALFORMED_PROSE_REFERENCE",
            message: `Prose reference ${link.written} is not a valid reference.`,
          }
        : {
            code: "UNRESOLVED_PROSE_REFERENCE",
            message: `Prose reference ${link.written} does not resolve.`,
          }),
    });
  }
  return diagnostics;
}

/** A code span that is exactly one link to a record that exists, and can be written without backticks. */
export interface CodeSpanLink {
  readonly filePath: string;
  /** 1-based line. */
  readonly line: number;
  /** Columns of the whole span, backticks included. */
  readonly start: number;
  readonly end: number;
  readonly target: string;
}

/** The warning code `wk check --fix` repairs. */
export const codeSpanLinkCode = "CODE_SPAN_LINK";

/**
 * The code spans that are exactly one link to a declared record: `` `@task.V3.T109` ``.
 *
 * When to use: `wk check` warnings and `wk check --fix`. Code spans hold no links, so the backticks turn a
 * real link into plain text: it is not indexed, not navigable and not highlighted, and a rename leaves it
 * behind.
 *
 * Details: a span that illustrates syntax (`@kind.name`), names a record that does not exist, or holds a
 * command is not listed, and neither is a fenced line. A span whose neighbours would join the link once
 * the backticks go (`` `@task.V3.T1`s ``) is not listed either, so every listed span is safe to unwrap.
 * Hand-built discoveries without source text list nothing.
 */
export function codeSpanLinks(discovery: RepositoryDiscovery): CodeSpanLink[] {
  const declared = declaredObjects(discovery);
  const artifacts = [
    ...discovery.plans,
    ...discovery.epics,
    ...discovery.logs,
    ...discovery.phases,
    ...discovery.specs,
    ...documentsOf(discovery),
  ];
  const found: CodeSpanLink[] = [];
  for (const { path, source } of artifacts) {
    if (source === undefined || !source.includes("`")) continue;
    const lines = source.split("\n");
    const fenced = fencedLines(lines);
    lines.forEach((line, index) => {
      if (fenced[index] || !line.includes("`")) return;
      for (const [start, end] of codeSpanRanges(line)) {
        const inner = line.slice(start, end).replace(/^`+|`+$/g, "").trim();
        const [token, ...rest] = proseLinkTokens(inner);
        if (
          !token ||
          rest.length > 0 ||
          token.kind !== "record" ||
          token.start !== 0 ||
          token.end !== inner.length ||
          !declared.has(token.text)
        )
          continue;
        const before = line[start - 1];
        const after = line[end];
        if (
          (before !== undefined && /[\w@\\]/.test(before)) ||
          (after !== undefined &&
            (/[\w#-]/.test(after) ||
              (after === "." && /\w/.test(line[end + 1] ?? ""))))
        )
          continue;
        found.push({
          filePath: path,
          line: index + 1,
          start,
          end,
          target: token.text,
        });
      }
    });
  }
  return found;
}

/** Warnings for {@link codeSpanLinks}: the link is in backticks, so it is not a link. */
export function codeSpanLinkWarnings(
  discovery: RepositoryDiscovery,
): RepositoryDiagnostic[] {
  return codeSpanLinks(discovery).map(
    ({ filePath, line, start, end, target }) => ({
      code: codeSpanLinkCode,
      filePath,
      line,
      start,
      end,
      message: `${target} is in backticks, so it is not a link; write it without them.`,
    }),
  );
}

/** The warning codes `wk check --fix` repairs. */
export const fixableWarningCodes: ReadonlySet<string> = new Set([
  codeSpanLinkCode,
]);

/** A decision written in prose with the `Decision (judge, date):` lead-in. */
export interface ProseDecision {
  readonly filePath: string;
  readonly line: number;
  readonly judge: "user" | "agent";
  readonly date: string;
  /** The timestamp of the note or comment that holds it, when it is one. */
  readonly timestamp?: string;
  readonly text: string;
  /**
   * The whole decision: its lead line through the line before the next
   * decision or paragraph end, with the `Why:` and `Reverse:` paragraphs that
   * follow it.
   */
  readonly paragraph: string;
}

/** The lead-in, plain or bold: `Decision (agent, 2026-11-09): text`. */
export const decisionLead =
  /^\s*\*{0,2}Decision \((user|agent),\s*([^)]+)\):\*{0,2}\s*(.*)$/;

const startsDecision = (line: string): boolean =>
  /^\*{0,2}Decision \(/.test(line);

const continuesDecision = (line: string | undefined): boolean =>
  line !== undefined && /^\*{0,2}(?:Why|Reverse):/.test(line);

/** The physical line (0-based) of a decision lead, searching from `from`. */
function decisionLine(
  lines: readonly string[],
  lead: string,
  from: number,
): number | undefined {
  const key = lead.slice(0, 40);
  for (let index = Math.max(0, from); index < lines.length; index += 1)
    if (lines[index]!.includes(key)) return index;
  return undefined;
}

/**
 * Find the decisions written in prose by the writing convention
 * `Decision (user|agent, date): … Why: … Reverse: …`.
 *
 * When to use: to list the decisions agents made (`wk status`); the
 * convention itself is never checked.
 *
 * Details: the lead-in may be bold. `Why:` and `Reverse:` may follow on the
 * lead's own lines or as paragraphs of their own.
 */
export function proseDecisions(
  discovery: RepositoryDiscovery,
): ProseDecision[] {
  const decisions: ProseDecision[] = [];
  for (const text of proseIndex(discovery).texts) {
    if (text.structuralLinesSkipped) continue;
    let cursor = text.line - 1;
    let open: { paragraph: string } | undefined;
    for (const paragraph of text.text.split(/\n\s*\n/)) {
      const lines = paragraph.split("\n").map((line) => line.trim());
      if (open && continuesDecision(lines[0])) {
        open.paragraph += `\n${lines.join("\n")}`;
        continue;
      }
      open = undefined;
      lines.forEach((line, index) => {
        const lead = decisionLead.exec(line);
        if (!lead) return;
        const rest = lines.slice(index + 1);
        const end = rest.findIndex(startsDecision);
        const body = end < 0 ? rest : rest.slice(0, end);
        const physical = text.source
          ? decisionLine(text.source.lines, line, cursor)
          : undefined;
        if (physical !== undefined) cursor = physical + 1;
        const found = {
          filePath: text.filePath,
          line: physical === undefined ? text.line : physical + 1,
          judge: lead[1] as "user" | "agent",
          date: lead[2]!.trim(),
          ...(text.entry === undefined
            ? {}
            : { timestamp: text.entry.timestamp }),
          text: lead[3]!,
          paragraph: [line, ...body].join("\n"),
        };
        decisions.push(found);
        open = found;
      });
    }
  }
  for (const { path, model } of discovery.specs) {
    model.lines.forEach((line, index) => {
      const lead = decisionLead.exec(line.content);
      if (!lead) return;
      const following = model.lines.slice(index + 1, index + 12);
      const paragraphEnd = following.findIndex(
        ({ content }) => !content.trim() || startsDecision(content.trim()),
      );
      decisions.push({
        filePath: path,
        line: line.number,
        judge: lead[1] as "user" | "agent",
        date: lead[2]!.trim(),
        text: lead[3]!,
        paragraph: [
          line,
          ...following.slice(
            0,
            paragraphEnd < 0 ? following.length : paragraphEnd,
          ),
        ]
          .map(({ content }) => content.trim())
          .join("\n"),
      });
    });
  }
  return decisions;
}

/** Record links whose target is not declared, and malformed record tokens. */
export function danglingRecordLinks(
  links: readonly WorkflowLink[],
  declared: ReadonlyMap<string, DeclaredObject>,
): WorkflowLink[] {
  return links.filter(
    (link) =>
      link.kind === "record" && (link.malformed || !declared.has(link.target)),
  );
}

/** Declared objects that no link targets. A report, never a failure. */
export function orphanObjects(
  links: readonly WorkflowLink[],
  declared: ReadonlyMap<string, DeclaredObject>,
  containers: ReadonlySet<string> = new Set(),
): DeclaredObject[] {
  // A link to an item of a document is a link to the document, and an item is never an orphan.
  const targeted = new Set(
    links.flatMap(({ target }) => {
      const item = target.indexOf("#");
      return item > 0 && target.startsWith("@")
        ? [target, target.slice(0, item)]
        : [target];
    }),
  );
  return [...declared.values()].filter(
    ({ id }) => !id.includes("#") && !targeted.has(id) && !containers.has(id),
  );
}
