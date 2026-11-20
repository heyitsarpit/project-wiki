import { stat } from "node:fs/promises";
import { isAbsolute, join, posix, relative } from "node:path";

import {
  checkProposedRepositoryWithSourceSnapshot,
  readCheckedRepositoryLinks,
} from "./checked-repository.js";
import type { FileChange, FileTransactionOptions } from "./file-transaction.js";
import { markdownNamePattern, parseMarkdownRecord } from "./markdown-records.js";
import { proposeSupersedes } from "./markdown-record-edit.js";
import { fencedLines } from "./markdown-scan.js";
import {
  convertDocument,
  convertNoteDecision,
  frontmatterLines,
  parseStem,
  relativeLinks,
  rewriteCodeLinks,
  startsWithFrontmatter,
  type DocumentConversion,
  type DocumentWorld,
  type TextEdit,
} from "./migrate-docs-text.js";
import { RECORDS_DIR } from "./records-dir.js";
import { formatRecordSource } from "./workflow-cli/repair-format.js";
import {
  documentsOf,
  overlayRepositorySourceSnapshot,
  removeRepositorySourceSnapshot,
  type RepositoryDiagnostic,
} from "./repository-discovery.js";
import {
  executeRepositoryMutation,
  type RepositoryMutationContext,
  type RepositoryMutationObserver,
} from "./repository-mutation.js";
import { documentKinds } from "./workflow-documents.js";
import { proseEntries, proseLinkTokens } from "./workflow-links.js";

/**
 * `wk migrate docs`: give old-style Markdown files a kind, a name and a status, turn their decision
 * markers into tags, and point links at names instead of paths.
 *
 * When to use: once per kind and folder, on files written before Markdown records existed. It is best
 * effort: whatever it cannot convert it reports with file and line and leaves unchanged, and the
 * repository it leaves still passes `wk check`. A second run changes nothing.
 *
 * Details: it plans every change in memory, checks the proposed repository, and drops the file whose
 * change introduced a finding (reporting it) until the check is clean; a run that cannot attribute a
 * finding writes nothing. Links in every record are rewritten, not only in the chosen paths, because
 * a renamed file would otherwise leave them dangling. Files that already open with frontmatter are
 * skipped.
 */

export interface MigrateDocsOptions {
  readonly kind: string;
  readonly paths: readonly string[];
  readonly dryRun: boolean;
  readonly transactionOptions?: Pick<FileTransactionOptions, "removeBackup">;
  readonly mutationObserver?: RepositoryMutationObserver;
}

/** One file the migration changes: where it ends up, where it came from, and what changed in it. */
export interface DocsChange {
  readonly path: string;
  readonly from?: string;
  readonly edits: readonly TextEdit[];
}

/** One thing left unchanged, with the line it is on. */
export interface DocsReport {
  readonly filePath: string;
  readonly line: number;
  readonly message: string;
}

export interface MigrateDocsResult {
  readonly written: boolean;
  readonly changes: readonly DocsChange[];
  readonly reports: readonly DocsReport[];
}

/** A Markdown file the run may migrate: its new place and name. */
interface Candidate {
  readonly path: string;
  readonly source: string;
  readonly name: string;
  readonly newPath: string;
  readonly fileDate?: string;
  readonly address: string;
  readonly oldStem: string;
}

/** Everything about the repository the plan reads, gathered once. */
interface Facts {
  readonly kind: string;
  readonly allowed: readonly string[] | undefined;
  readonly files: ReadonlyMap<string, string>;
  readonly selected: ReadonlySet<string>;
  readonly candidates: readonly Candidate[];
  readonly staticReports: readonly DocsReport[];
  /** Documents that already have frontmatter, by address. */
  readonly framed: ReadonlyMap<string, { path: string; names: readonly string[] }>;
  readonly notes: ReadonlyMap<
    string,
    readonly { text: string; lines: readonly number[] }[]
  >;
  readonly existing: ReadonlySet<string>;
}

const eolOf = (source: string): string => (source.includes("\r\n") ? "\r\n" : "\n");
const recordFile = (path: string): boolean => /\.(?:md|task|log|plan)$/.test(path);

function normalizeSelection(root: string, path: string): string {
  const relativePath = isAbsolute(path) ? relative(root, path) : path;
  const clean = posix.normalize(relativePath.split("\\").join("/")).replace(/\/$/, "");
  if (clean !== RECORDS_DIR && !clean.startsWith(`${RECORDS_DIR}/`))
    throw new Error(`${path} is outside the records folder ${RECORDS_DIR}/.`);
  return clean;
}

async function gatherFacts(
  context: RepositoryMutationContext,
  options: MigrateDocsOptions,
): Promise<Facts> {
  const { root, sourceSnapshot, checkedSnapshot } = context;
  const config = readCheckedRepositoryLinks(checkedSnapshot)?.config ?? {};
  const kinds = documentKinds(config);
  if (!kinds.has(options.kind))
    throw new Error(
      `Kind ${options.kind} is not declared; declared kinds: ${[...kinds.keys()].join(", ")}.`,
    );
  const files = new Map(
    sourceSnapshot.files.flatMap(({ path }) => {
      const content = sourceSnapshot.contents.get(path);
      return content === undefined ? [] : [[path, content] as const];
    }),
  );
  const staticReports: DocsReport[] = [];
  const selections = options.paths.map((path) => normalizeSelection(root, path));
  const selected = new Set<string>();
  for (const selection of selections) {
    const matches = [...files.keys()].filter(
      (path) =>
        recordFile(path) &&
        (path === selection || path.startsWith(`${selection}/`)),
    );
    for (const path of matches) selected.add(path);
    if (matches.length === 0)
      staticReports.push({
        filePath: selection,
        line: 1,
        message: "matches no record file",
      });
  }

  const framed = new Map<string, { path: string; names: string[] }>();
  for (const { path, model } of documentsOf(checkedSnapshot.discovery)) {
    const fm = model.frontmatter;
    if (fm)
      framed.set(`@${fm.kind}.${fm.name}`, {
        path,
        names: [fm.name, posix.basename(path, ".md")],
      });
  }
  const takenNames = new Map(
    [...framed.entries()].flatMap(([address, { path }]) =>
      address.startsWith(`@${options.kind}.`)
        ? [[address.slice(options.kind.length + 2), path] as const]
        : [],
    ),
  );

  const candidates: Candidate[] = [];
  const claimed = new Set<string>();
  for (const path of [...selected].filter((entry) => entry.endsWith(".md")).sort()) {
    const source = files.get(path)!;
    if (startsWithFrontmatter(source)) {
      const bad = parseMarkdownRecord(source).findings.find(
        ({ code }) => code === "MARKDOWN_FRONTMATTER",
      );
      if (bad)
        staticReports.push({
          filePath: path,
          line: bad.line,
          message: `a frontmatter block it cannot read; left unchanged (${bad.message})`,
        });
      continue;
    }
    const stem = posix.basename(path, ".md");
    const parsed = parseStem(stem);
    const fail = (message: string) =>
      staticReports.push({ filePath: path, line: 1, message });
    if (parsed.form === "nameless") {
      fail("the file name has no name, only a date; rename the file by hand, then migrate it");
      continue;
    }
    if (parsed.form === "middle") {
      fail("the date is in the middle of the file name; rename the file by hand, then migrate it");
      continue;
    }
    if (!markdownNamePattern.test(parsed.name)) {
      fail(`${parsed.name} is not a valid name (a letter, then letters, digits and hyphens); left unchanged`);
      continue;
    }
    const newPath =
      parsed.form === "suffix"
        ? posix.join(posix.dirname(path), `${parsed.date}-${parsed.name}.md`)
        : path;
    if (newPath !== path && (files.has(newPath) || claimed.has(newPath))) {
      fail(`${newPath} already exists; left unchanged`);
      continue;
    }
    claimed.add(newPath);
    candidates.push({
      path,
      source,
      name: parsed.name,
      newPath,
      ...("date" in parsed ? { fileDate: parsed.date } : {}),
      address: `@${options.kind}.${parsed.name}`,
      oldStem: stem,
    });
  }
  const byName = new Map<string, Candidate[]>();
  for (const candidate of candidates)
    byName.set(candidate.name, [...(byName.get(candidate.name) ?? []), candidate]);
  const settled = candidates.filter((candidate) => {
    const clash = takenNames.get(candidate.name);
    const same = byName.get(candidate.name)!;
    if (clash === undefined && same.length === 1) return true;
    staticReports.push({
      filePath: candidate.path,
      line: 1,
      message: `${candidate.address} would duplicate ${[...(clash === undefined ? [] : [clash]), ...same.filter((entry) => entry !== candidate).map(({ path }) => path)].join(" and ")}; left unchanged`,
    });
    return false;
  });

  const notes = new Map<string, { text: string; lines: readonly number[] }[]>();
  for (const entry of proseEntries(checkedSnapshot.discovery))
    if (selected.has(entry.filePath))
      notes.set(entry.filePath, [
        ...(notes.get(entry.filePath) ?? []),
        { text: entry.text, lines: entry.lines },
      ]);

  const existing = new Set(files.keys());
  const targets = new Set<string>();
  for (const candidate of settled) {
    const lines = candidate.source.split(/\r?\n/);
    const fenced = fencedLines(lines);
    lines.forEach((line, index) => {
      if (fenced[index]) return;
      for (const link of relativeLinks(line, posix.dirname(candidate.path)))
        if (!existing.has(link.target)) targets.add(link.target);
    });
  }
  await Promise.all(
    [...targets].map(async (target) => {
      try {
        await stat(join(root, target));
        existing.add(target);
      } catch {
        // a missing target stays out of the set and is reported by the conversion
      }
    }),
  );
  return {
    kind: options.kind,
    allowed: kinds.get(options.kind),
    files,
    selected,
    candidates: settled,
    staticReports,
    framed,
    notes,
    existing,
  };
}

/** What the plan knows about the migrated documents: where they are and what they are called. */
interface Maps {
  readonly address: ReadonlyMap<string, string>;
  readonly renamed: ReadonlyMap<string, string>;
}

function mapsOf(active: readonly Candidate[]): Maps {
  return {
    address: new Map(active.map(({ path, address }) => [path, address])),
    renamed: new Map(
      active.flatMap(({ path, newPath }) =>
        path === newPath ? [] : [[path, newPath] as const],
      ),
    ),
  };
}

function worldOf(
  facts: Facts,
  active: readonly Candidate[],
  maps: Maps,
  candidate: Candidate,
  markers: boolean,
): DocumentWorld {
  return {
    kind: facts.kind,
    name: candidate.name,
    allowed: facts.allowed,
    fileDate: candidate.fileDate,
    addressOfPath: (path) => maps.address.get(path),
    successorOf: (target) => {
      if (target.startsWith("@"))
        return target !== candidate.address &&
          (facts.framed.has(target) || active.some(({ address }) => address === target))
          ? target
          : undefined;
      const stem = target.replace(/^code:/, "");
      // A file name that still carries its date in the old place names the record by its name.
      const parsed = parseStem(stem);
      const names = [stem, ...(parsed.form === "none" || parsed.form === "middle" || parsed.form === "nameless" ? [] : [parsed.name])];
      const found =
        active.find(
          (entry) =>
            entry !== candidate &&
            (names.includes(entry.name) ||
              entry.oldStem === stem ||
              entry.path === stem ||
              posix.basename(entry.newPath, ".md") === stem),
        )?.address ??
        [...facts.framed.entries()].find(
          ([address, { names: known }]) =>
            address.startsWith(`@${facts.kind}.`) &&
            names.some((name) => known.includes(name)),
        )?.[0];
      return found;
    },
    directory: posix.dirname(candidate.path),
    renamed: maps.renamed,
    exists: (path) => facts.existing.has(path),
    markers,
  };
}

/** A conversion that reads back clean: with markers if they read back, else without. */
function convertClean(
  facts: Facts,
  active: readonly Candidate[],
  maps: Maps,
  candidate: Candidate,
): DocumentConversion {
  const attempt = (markers: boolean) => {
    const conversion = convertDocument(
      candidate.source,
      worldOf(facts, active, maps, candidate, markers),
    );
    if (conversion.failure !== undefined) return { conversion, problem: undefined };
    const text = [
      ...frontmatterLines({ kind: facts.kind, name: candidate.name, steps: conversion.steps }),
      conversion.body,
    ].join("\n");
    const problem = parseMarkdownRecord(text).findings[0];
    return { conversion, problem };
  };
  const first = attempt(true);
  if (first.problem === undefined) return first.conversion;
  const second = attempt(false);
  if (second.problem === undefined) return second.conversion;
  return {
    ...second.conversion,
    failure: `the result would not read back clean (${second.problem.code}: ${second.problem.message})`,
  };
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The places that still write a renamed file's old path (or its old file name) as plain text: the
 * migration rewrites links, not prose, so each is reported for the user to fix.
 */
function plainPathMentions(
  files: ReadonlyMap<string, string>,
  changes: readonly FileChange[],
  active: readonly Candidate[],
): DocsReport[] {
  const renamed = active.filter(({ path, newPath }) => path !== newPath);
  if (renamed.length === 0) return [];
  const final = new Map(files);
  for (const change of changes)
    if (change.content === null) final.delete(change.path);
    else final.set(change.path, change.content);
  const reports: DocsReport[] = [];
  for (const [path, text] of final) {
    if (!recordFile(path)) continue;
    const lines = text.split(/\r?\n/);
    const fenced = path.endsWith(".md") ? fencedLines(lines) : lines.map(() => false);
    lines.forEach((line, index) => {
      if (fenced[index]) return;
      for (const { path: old } of renamed)
        for (const needle of [old, posix.basename(old)])
          if (new RegExp(`(?<![\\w/.:-])${escapeRegExp(needle)}(?![\\w])`).test(line)) {
            reports.push({
              filePath: path,
              line: index + 1,
              message: `mentions the renamed file's old path ${old} in plain text; update it by hand`,
            });
            return;
          }
    });
  }
  return reports;
}

/** The planned result of one pass: the file changes, what to tell the user, and who owns each file. */
interface Plan {
  readonly changes: FileChange[];
  readonly summary: DocsChange[];
  readonly reports: DocsReport[];
  /** Each changed path and the unit (the original path of a migrated file, else the path itself). */
  readonly unitOf: ReadonlyMap<string, string>;
  readonly active: readonly Candidate[];
  readonly newToOld: ReadonlyMap<string, string>;
}

function plan(facts: Facts, reverted: ReadonlyMap<string, string>): Plan {
  let active = facts.candidates.filter(({ path }) => !reverted.has(path));
  const failed = new Map<string, string>();
  let conversions: { candidate: Candidate; conversion: DocumentConversion }[] = [];
  for (;;) {
    const maps = mapsOf(active);
    conversions = active.map((candidate) => ({
      candidate,
      conversion: convertClean(facts, active, maps, candidate),
    }));
    const bad = conversions.filter(({ conversion }) => conversion.failure !== undefined);
    if (bad.length === 0) break;
    for (const { candidate, conversion } of bad) failed.set(candidate.path, conversion.failure!);
    active = active.filter(({ path }) => !failed.has(path));
  }
  const maps = mapsOf(active);

  const supersededBy = new Map<string, Candidate[]>();
  for (const { candidate, conversion } of conversions)
    if (conversion.supersededBy !== undefined)
      supersededBy.set(conversion.supersededBy, [
        ...(supersededBy.get(conversion.supersededBy) ?? []),
        candidate,
      ]);

  const changes: FileChange[] = [];
  const summary: DocsChange[] = [];
  const reports: DocsReport[] = [...facts.staticReports];
  const unitOf = new Map<string, string>();
  for (const [path, reason] of reverted)
    reports.push({ filePath: path, line: 1, message: `left unchanged: ${reason}` });
  for (const [path, reason] of failed)
    reports.push({ filePath: path, line: 1, message: `left unchanged: ${reason}` });

  for (const { candidate, conversion } of conversions) {
    const olds = supersededBy.get(candidate.address) ?? [];
    const supersedes = olds[0]?.address;
    for (const extra of olds.slice(1))
      reports.push({
        filePath: extra.path,
        line: 1,
        message: `${candidate.address} already supersedes ${supersedes}; its supersedes line is not written for ${extra.address}`,
      });
    const header = frontmatterLines({
      kind: facts.kind,
      name: candidate.name,
      steps: conversion.steps,
      supersedes,
    });
    const eol = eolOf(candidate.source);
    const content = `${header.join(eol)}${eol}${conversion.body}`;
    const renamedTo = candidate.newPath !== candidate.path;
    changes.push(
      ...(renamedTo
        ? [
            { path: candidate.path, expected: candidate.source, content: null },
            { path: candidate.newPath, expected: null, content },
          ]
        : [{ path: candidate.path, expected: candidate.source, content }]),
    );
    unitOf.set(candidate.newPath, candidate.path);
    summary.push({
      path: candidate.newPath,
      ...(renamedTo ? { from: candidate.path } : {}),
      edits: [
        ...(renamedTo
          ? [{ kind: "rename" as const, text: `${candidate.path} -> ${candidate.newPath}` }]
          : []),
        ...header
          .map((text, index) => ({ kind: "frontmatter" as const, line: index + 1, text }))
          .filter(({ text }) => text !== "---"),
        ...conversion.edits.map((edit) => ({
          ...edit,
          ...(edit.line === undefined ? {} : { line: edit.line + header.length }),
        })),
      ],
    });
    for (const { line, message } of conversion.reports)
      reports.push({ filePath: candidate.newPath, line: line + header.length, message });
  }

  const patches = new Map<string, string>();
  for (const [address, olds] of supersededBy) {
    const found = facts.framed.get(address);
    if (found !== undefined && olds[0] !== undefined)
      patches.set(found.path, olds[0].address);
  }
  const done = new Set(active.map(({ path }) => path));
  for (const [path, source] of facts.files) {
    if (!recordFile(path) || done.has(path) || reverted.has(path)) continue;
    const eol = eolOf(source);
    const lines = source.split(/\r?\n/);
    const edits: TextEdit[] = [];
    const markdown = path.endsWith(".md");
    if (facts.selected.has(path) && /\.(?:task|log)$/.test(path))
      for (const { text, lines: at } of facts.notes.get(path) ?? []) {
        const { edit, report } = convertNoteDecision(text, at, (line) => lines[line - 1]);
        if (report) reports.push({ filePath: path, ...report });
        if (edit) {
          lines[edit.line - 1] = edit.text;
          edits.push({ kind: "tag", line: edit.line, text: edit.text.trim() });
        }
      }
    const fenced = markdown ? fencedLines(lines) : lines.map(() => false);
    const directory = posix.dirname(path);
    lines.forEach((line, index) => {
      if (fenced[index]) return;
      const codes = rewriteCodeLinks(line, (target) => maps.address.get(target));
      let text = codes.text;
      for (const replaced of codes.replaced)
        edits.push({ kind: "link", line: index + 1, text: replaced });
      for (const anchored of codes.anchored)
        reports.push({
          filePath: path,
          line: index + 1,
          message: `${anchored} has an anchor; left as a code link`,
        });
      if (markdown)
        for (const link of relativeLinks(text, directory)) {
          const renamed = maps.renamed.get(link.target);
          if (renamed === undefined) continue;
          const next = `${link.written.startsWith("./") ? "./" : ""}${posix.relative(directory, renamed)}${link.fragment}`;
          text = text.replace(`](${link.written})`, `](${next})`);
          edits.push({ kind: "link", line: index + 1, text: `${link.written} -> ${next}` });
        }
      lines[index] = text;
    });
    let content = lines.join(eol);
    const patch = patches.get(path);
    if (patch !== undefined) {
      const proposed = proposeSupersedes(content, patch, "add");
      if (proposed.ok && proposed.content !== content) {
        content = proposed.content;
        edits.push({ kind: "frontmatter", text: `supersedes ${patch}` });
      } else if (!proposed.ok)
        reports.push({ filePath: path, line: 1, message: `could not write supersedes ${patch}: ${proposed.message}` });
    }
    if (content === source) continue;
    changes.push({ path, expected: source, content });
    unitOf.set(path, path);
    summary.push({ path, edits });
  }
  const formatted = changes.map((change) =>
    change.content === null
      ? change
      : { ...change, content: formatRecordSource(change.path, change.content) },
  );
  reports.push(...plainPathMentions(facts.files, formatted, active));
  const order = (left: { path: string }, right: { path: string }) =>
    left.path.localeCompare(right.path);
  return {
    changes: formatted,
    summary: summary.sort(order),
    reports: reports.sort(
      (left, right) =>
        left.filePath.localeCompare(right.filePath) || left.line - right.line,
    ),
    unitOf,
    active,
    newToOld: new Map(active.map(({ path, newPath }) => [newPath, path])),
  };
}

const diagnosticKey = (code: string, path: string, message: string): string =>
  `${code}\u0000${path}\u0000${message}`;

/** The findings the proposed repository has that the current one did not. */
async function introducedDiagnostics(
  context: RepositoryMutationContext,
  planned: Plan,
): Promise<RepositoryDiagnostic[]> {
  let proposed = context.sourceSnapshot;
  for (const change of planned.changes)
    proposed =
      change.content === null
        ? await removeRepositorySourceSnapshot(context.root, proposed, change.path)
        : await overlayRepositorySourceSnapshot(context.root, proposed, change.path, change.content);
  const checked = await checkProposedRepositoryWithSourceSnapshot(
    context.root,
    proposed,
    context.checkedSnapshot,
  );
  const prior = new Map<string, number>();
  for (const { code, filePath, message } of context.checkedSnapshot.result.diagnostics) {
    const key = diagnosticKey(code, filePath, message);
    prior.set(key, (prior.get(key) ?? 0) + 1);
  }
  return checked.result.diagnostics.filter(({ code, filePath, message }) => {
    const key = diagnosticKey(code, planned.newToOld.get(filePath) ?? filePath, message);
    const left = prior.get(key) ?? 0;
    if (left === 0) return true;
    prior.set(key, left - 1);
    return false;
  });
}

/** The unit a finding belongs to: the file it is in, or the migrated file whose path it names. */
function attribute(
  diagnostic: RepositoryDiagnostic,
  planned: Plan,
  reverted: ReadonlyMap<string, string>,
): string | undefined {
  const unit =
    planned.unitOf.get(diagnostic.filePath) ??
    planned.active.find(
      ({ path, newPath }) =>
        diagnostic.message.includes(path) || diagnostic.message.includes(newPath),
    )?.path;
  return unit === undefined || reverted.has(unit) ? undefined : unit;
}

/**
 * The migrated files whose old path a `code:` link still names after the plan: the checker resolves
 * code links against the disk, so only the plan can see that the rename would leave them dangling.
 */
function danglingCodeLinks(
  files: ReadonlyMap<string, string>,
  planned: Plan,
): Map<string, string> {
  const gone = new Set(
    planned.active.flatMap(({ path, newPath }) => (path === newPath ? [] : [path])),
  );
  const found = new Map<string, string>();
  if (gone.size === 0) return found;
  const final = new Map(files);
  for (const change of planned.changes)
    if (change.content === null) final.delete(change.path);
    else final.set(change.path, change.content);
  for (const [path, text] of final) {
    const lines = text.split(/\r?\n/);
    const fenced = path.endsWith(".md") ? fencedLines(lines) : lines.map(() => false);
    lines.forEach((line, index) => {
      if (fenced[index]) return;
      for (const token of proseLinkTokens(line)) {
        const target = token.kind === "code" ? /^code:([^#:?]+)/.exec(token.text)?.[1] : undefined;
        if (target !== undefined && gone.has(target) && !found.has(target))
          found.set(
            target,
            `${path}:${index + 1} links code:${target}, which would no longer exist`,
          );
      }
    });
  }
  return found;
}

/**
 * The plan whose repository passes the check: the full plan, minus each unit whose change introduced
 * a finding, until none is introduced.
 */
async function settle(
  context: RepositoryMutationContext,
  facts: Facts,
): Promise<Plan> {
  const reverted = new Map<string, string>();
  for (;;) {
    const planned = plan(facts, reverted);
    const dangling = danglingCodeLinks(facts.files, planned);
    if (dangling.size > 0) {
      for (const [unit, reason] of dangling)
        reverted.set(unit, `the change would leave a dangling link: ${reason}`);
      continue;
    }
    const introduced = await introducedDiagnostics(context, planned);
    if (introduced.length === 0) return planned;
    const before = reverted.size;
    for (const diagnostic of introduced) {
      const unit = attribute(diagnostic, planned, reverted);
      if (unit !== undefined)
        reverted.set(
          unit,
          `the change would fail wk check (${diagnostic.code} at ${diagnostic.filePath}:${diagnostic.line}: ${diagnostic.message})`,
        );
    }
    if (reverted.size === before) {
      const blocked = `the migration would fail wk check (${introduced[0]!.code} at ${introduced[0]!.filePath}:${introduced[0]!.line}: ${introduced[0]!.message}); nothing was changed`;
      for (const unit of new Set(planned.unitOf.values())) reverted.set(unit, blocked);
      return plan(facts, reverted);
    }
  }
}

/** Run `wk migrate docs`. */
export function migrateDocs(
  rootDirectory: string,
  options: MigrateDocsOptions,
): Promise<MigrateDocsResult> {
  return executeRepositoryMutation(
    rootDirectory,
    async (context) => {
      const facts = await gatherFacts(context, options);
      const planned = await settle(context, facts);
      return {
        changes: planned.changes,
        dryRun: options.dryRun,
        ...(options.transactionOptions === undefined
          ? {}
          : { transactionOptions: options.transactionOptions }),
        validate: async () => undefined,
        postcondition: async (_context, transaction) => ({
          written: transaction.written,
          changes: planned.summary,
          reports: planned.reports,
        }),
      };
    },
    options.mutationObserver === undefined
      ? {}
      : { observer: options.mutationObserver },
  );
}
