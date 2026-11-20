import type {
  RepositoryDiagnostic,
  RepositoryDiscovery,
} from "./repository-discovery.js";

/**
 * Which record replaced which: `superseded_by @<address>` in a Plan, a Task or a Spec.
 *
 * When to use: the check, the link index and `wk show` all read supersessions from here, so the three
 * kinds are never read apart.
 *
 * Details: the link is stored in the record that was replaced, not in its replacement, because one
 * proposal or Plan often replaces many Specs; a Markdown record names what it replaces in its own
 * `supersedes` line. The replacement is any declared address: a Plan, an Epic, a Task, a Spec, a
 * Markdown record or one of its items. A record that names a replacement has status `superseded`.
 */
export interface Supersession {
  /** The replaced record: `@plan.ID`, `@task.EPIC.T1` or `@spec.NAME`. */
  readonly address: string;
  readonly status: string;
  /** The replacement, as written. */
  readonly target: string;
  readonly filePath: string;
  readonly line: number;
}

export function supersessions(discovery: RepositoryDiscovery): Supersession[] {
  const found: Supersession[] = [];
  for (const { path, model } of discovery.plans)
    if (model.supersededBy)
      found.push({
        address: `@plan.${model.id}`,
        status: model.status ?? "",
        target: model.supersededBy.value,
        filePath: path,
        line: model.supersededBy.line,
      });
  for (const { path, model } of discovery.phases)
    for (const task of model.tasks)
      if (task.supersededBy)
        found.push({
          address: `@task.${model.epicId}.${task.id}`,
          status: task.status,
          target: task.supersededBy.value,
          filePath: path,
          line: task.supersededBy.line,
        });
  for (const { path, model } of discovery.specs) {
    const target = model.header.supersededBy?.[0];
    if (!model.name || target === undefined) continue;
    const line =
      model.roots.find(({ content }) => /^superseded_by(\s|$)/.test(content))
        ?.line ?? 1;
    found.push({
      address: `@spec.${model.name}`,
      status: model.header.status[0] ?? "",
      target: target.trim(),
      filePath: path,
      line,
    });
  }
  return found;
}

/** What `wk check` finds wrong with a link to a replacement. */
export function supersessionDiagnostics(
  discovery: RepositoryDiscovery,
  declared: ReadonlyMap<string, unknown>,
): RepositoryDiagnostic[] {
  return supersessions(discovery).flatMap((link) => {
    const at = { filePath: link.filePath, line: link.line };
    if (link.status !== "superseded")
      return [
        {
          ...at,
          code: "SUPERSEDED_BY_STATUS",
          message: `${link.address} names a replacement but its status is ${link.status || "missing"}; the status must be superseded.`,
        },
      ];
    if (link.target === link.address)
      return [
        {
          ...at,
          code: "SUPERSEDED_BY_SELF",
          message: `${link.address} cannot be superseded by itself.`,
        },
      ];
    if (!declared.has(link.target))
      return [
        {
          ...at,
          code: "SUPERSEDED_BY_UNRESOLVED",
          message: `${link.address} is superseded by ${link.target}, which does not resolve.`,
        },
      ];
    return [];
  });
}

/** What `wk show` adds to a record: the record that replaced it, and the records it replaced. */
export function supersessionFacts(
  discovery: RepositoryDiscovery,
  address: string,
): { readonly supersededBy?: string; readonly supersedes?: string[] } {
  const own = supersessions(discovery).find((link) => link.address === address);
  const replaced = supersededRecords(discovery, address);
  return {
    ...(own === undefined ? {} : { supersededBy: own.target }),
    ...(replaced.length === 0 ? {} : { supersedes: replaced }),
  };
}

/** The addresses of the records a replacement replaced, for `wk show`. */
export function supersededRecords(
  discovery: RepositoryDiscovery,
  target: string,
): string[] {
  return supersessions(discovery)
    .filter((link) => link.target === target)
    .map(({ address }) => address);
}
