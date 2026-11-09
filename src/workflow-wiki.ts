import { resolve } from "node:path";

import { checkRepositoryWithDiscovery } from "./checked-repository.js";
import { getTaskReadinessSummaries } from "./repository-graph.js";
import {
  readWorkflowProjectConfig,
  resolveLinkTargets,
} from "./workflow-link-targets.js";
import {
  danglingRecordLinks,
  declaredObjects,
  orphanObjects,
  proseDecisions,
  workflowLinks,
  type DeclaredObject,
  type ProseDecision,
  type WorkflowLink,
} from "./workflow-links.js";

/** Every link in a repository, with what does not resolve and what nothing links to. */
export interface WorkflowLinkReport {
  readonly root: string;
  readonly valid: boolean;
  readonly links: readonly WorkflowLink[];
  readonly dangling: readonly WorkflowLink[];
  readonly orphans: readonly DeclaredObject[];
}

/** One link as reported: where it is written, and how. */
export interface ReportedLink {
  readonly filePath: string;
  readonly line: number;
  readonly via: string;
  readonly target: string;
  readonly written: string;
}

/** The derived home view of `workflow status`. */
export interface WorkflowStatus {
  readonly root: string;
  readonly valid: boolean;
  readonly diagnostics: number;
  readonly epics: readonly {
    readonly id: string;
    readonly title: string;
    readonly status: string;
    readonly loop: string | undefined;
    readonly lastNotes: readonly {
      readonly timestamp: string;
      readonly text: string;
    }[];
  }[];
  readonly pendingReads: readonly ProseDecision[];
  readonly ready: readonly { readonly id: string; readonly title: string }[];
  readonly dangling: number;
  readonly orphans: number;
}

async function linkReportWithSnapshot(rootDirectory: string) {
  const root = resolve(rootDirectory);
  const checked = await checkRepositoryWithDiscovery(root);
  const { discovery } = checked;
  const recordLinks = workflowLinks(discovery);
  const config = await readWorkflowProjectConfig(root);
  const targets = await resolveLinkTargets(root, recordLinks, config.config);
  const links = [...recordLinks, ...targets.appliesLinks];
  const declared = declaredObjects(discovery);
  const report: WorkflowLinkReport = {
    root,
    valid: checked.result.ok,
    links,
    dangling: [...danglingRecordLinks(links, declared), ...targets.dangling],
    orphans: orphanObjects(links, declared),
  };
  return { report, checked };
}

/**
 * Build the repository's link report for `workflow refs`.
 *
 * Details: it reports even when `workflow check` fails, because listing
 * what is broken is its purpose; `valid` says whether the check passed.
 */
export async function workflowLinkReport(
  rootDirectory: string,
): Promise<WorkflowLinkReport> {
  return (await linkReportWithSnapshot(rootDirectory)).report;
}

/**
 * The links that point at `target`: a record id, `code:PATH[#TEXT]` or
 * `skill:NAME[#slug]`.
 *
 * Details: record ids match exactly after canonicalization. A code or skill
 * target without `#` also matches every link into that file or skill.
 */
export function linksToTarget(
  report: WorkflowLinkReport,
  target: string,
): ReportedLink[] {
  const prefix = /^(?:code|skill):[^#]+$/.test(target)
    ? `${target}#`
    : undefined;
  return report.links
    .filter(
      (link) =>
        link.target === target ||
        (prefix !== undefined && link.target.startsWith(prefix)),
    )
    .map(reported);
}

/** Strip a link to its reported fields. */
export function reported(link: WorkflowLink): ReportedLink {
  return {
    filePath: link.filePath,
    line: link.line,
    via: link.via,
    target: link.target,
    written: link.written,
  };
}

/**
 * Derive `workflow status`: each Epic with its loop and last notes, decisions
 * waiting for the user's read, the ready queue, and counts of dangling links
 * and orphans. Nothing here is stored.
 */
export async function workflowStatus(
  rootDirectory: string,
  noteCount = 3,
): Promise<WorkflowStatus> {
  const { report, checked } = await linkReportWithSnapshot(rootDirectory);
  const { discovery } = checked;
  return {
    root: report.root,
    valid: report.valid,
    diagnostics: checked.result.diagnostics.length,
    epics: discovery.epics.map(({ model }) => ({
      id: model.id,
      title: model.title,
      status: model.status,
      loop: model.skill,
      lastNotes: (model.notes ?? [])
        .slice(-noteCount)
        .map(({ timestamp, text }) => ({
          timestamp,
          text: text.split("\n")[0] ?? "",
        })),
    })),
    pendingReads: proseDecisions(discovery).filter(
      ({ read }) => read === "pending",
    ),
    ready: checked.result.ok
      ? getTaskReadinessSummaries(checked)
          .filter(({ ready }) => ready)
          .map(({ epicId, task }) => ({
            id: `@task.${epicId}.${task.id}`,
            title: task.title,
          }))
      : [],
    dangling: report.dangling.length,
    orphans: report.orphans.length,
  };
}
