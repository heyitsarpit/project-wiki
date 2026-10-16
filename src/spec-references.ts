export type SpecObjectKind = "R" | "Q" | "FB" | "RK" | "ST" | "I" | "A" | "T";
export type ArtifactKind = "spec" | "plan" | "task";

export interface QualifiedReference {
  readonly target: string;
  readonly artifactKind: ArtifactKind;
  readonly artifactId: string;
  readonly objectId?: string;
  readonly specObjectKind?: SpecObjectKind;
}

export interface ReferenceContext {
  readonly artifactKind: ArtifactKind;
  readonly artifactId: string;
}

export interface LocalReferenceSyntax {
  readonly target: string;
  readonly scope: "local";
  readonly objectId: string;
  readonly candidateArtifacts: readonly ArtifactKind[];
}

export type ReferenceSyntax = QualifiedReference | LocalReferenceSyntax;

const identifier = "[A-Za-z][A-Za-z0-9_-]*";
const specObjectId = "(?:FB|RK|ST|R|Q|I|A|T)\\d+";
const planObjectId = "(?:O|D|C|Q|V)\\d+";
const orderedKey = "\\d+(?:[A-Za-z]\\d*)*";
const taskObjectId = new RegExp(`^T${orderedKey}$`);

function localReferenceSyntax(
  target: string,
): LocalReferenceSyntax | undefined {
  const match =
    /^@((?:FB|RK|ST|R|Q|I|A)\d+|T\d+(?:[A-Za-z]\d*)*|[ODCV]\d+)$/.exec(target);
  if (!match) return undefined;
  const objectId = match[1]!;
  const candidateArtifacts: ArtifactKind[] = [];
  if (new RegExp(`^(?:${specObjectId})$`).test(objectId))
    candidateArtifacts.push("spec");
  if (new RegExp(`^(?:${planObjectId})$`).test(objectId))
    candidateArtifacts.push("plan");
  if (taskObjectId.test(objectId)) candidateArtifacts.push("task");
  return { target, scope: "local", objectId, candidateArtifacts };
}

function bindLocalReference(
  reference: LocalReferenceSyntax,
  context: ReferenceContext,
): QualifiedReference | undefined {
  if (!reference.candidateArtifacts.includes(context.artifactKind))
    return undefined;
  if (context.artifactKind === "spec") {
    const specKind = /^(FB|RK|ST|R|Q|I|A|T)\d+$/.exec(
      reference.objectId,
    )?.[1] as SpecObjectKind | undefined;
    return specKind
      ? {
          target: reference.target,
          artifactKind: "spec",
          artifactId: context.artifactId,
          objectId: reference.objectId,
          specObjectKind: specKind,
        }
      : undefined;
  }
  if (
    context.artifactKind === "plan" &&
    new RegExp(`^(?:${planObjectId})$`).test(reference.objectId)
  ) {
    return {
      target: reference.target,
      artifactKind: "plan",
      artifactId: context.artifactId,
      objectId: reference.objectId,
    };
  }
  if (
    context.artifactKind === "task" &&
    taskObjectId.test(reference.objectId)
  ) {
    return {
      target: reference.target,
      artifactKind: "task",
      artifactId: context.artifactId,
      objectId: reference.objectId,
    };
  }
  return undefined;
}

export function parseReference(value: string): ReferenceSyntax | undefined;
export function parseReference(
  value: string,
  context: ReferenceContext,
): QualifiedReference | undefined;
export function parseReference(
  value: string,
  context?: ReferenceContext,
): ReferenceSyntax | undefined {
  const target = value.trim();
  const qualified = parseQualifiedReference(target);
  if (qualified) return qualified;
  const local = localReferenceSyntax(target);
  if (!local) return undefined;
  return context ? bindLocalReference(local, context) : local;
}

export function parseQualifiedReference(
  value: string,
): QualifiedReference | undefined {
  const target = value.trim();
  const spec = new RegExp(`^@spec\\.(${identifier})\\.(${specObjectId})$`).exec(
    target,
  );
  if (spec) {
    const objectId = spec[2]!;
    const kind = /^(FB|RK|ST|R|Q|I|A|T)/.exec(objectId)?.[1] as
      | SpecObjectKind
      | undefined;
    return kind
      ? {
          target,
          artifactKind: "spec",
          artifactId: spec[1]!,
          objectId,
          specObjectKind: kind,
        }
      : undefined;
  }

  const plan = new RegExp(
    `^@plan\\.(${identifier})(?:\\.(${planObjectId}))?$`,
  ).exec(target);
  if (plan) {
    return {
      target,
      artifactKind: "plan",
      artifactId: plan[1]!,
      ...(plan[2] ? { objectId: plan[2] } : {}),
    };
  }

  const task = new RegExp(`^@task\\.(${identifier})\\.T(${orderedKey})$`).exec(
    target,
  );
  if (task) {
    return {
      target,
      artifactKind: "task",
      artifactId: task[1]!,
      objectId: `T${task[2]}`,
    };
  }
  return undefined;
}

export function parseReferenceArray(
  value: string,
): QualifiedReference[] | undefined;
export function parseReferenceArray(
  value: string,
  context: ReferenceContext,
): QualifiedReference[] | undefined;
export function parseReferenceArray(
  value: string,
  context?: ReferenceContext,
): QualifiedReference[] | undefined {
  const targets = expandReferenceArraySyntax(value);
  if (!targets) return undefined;
  const references = targets.map((target) =>
    context ? parseReference(target, context) : parseQualifiedReference(target),
  );
  return references.every((reference) => reference !== undefined)
    ? (references as QualifiedReference[])
    : undefined;
}

const sharedPrefixGroupPattern =
  /^(@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*)\.\{([^{}]*)\}$/;

function splitReferenceArrayItems(value: string): string[] | undefined {
  const items: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === "{") {
      if (depth !== 0) return undefined;
      depth = 1;
    } else if (character === "}") {
      if (depth !== 1) return undefined;
      depth = 0;
    } else if (character === "," && depth === 0) {
      items.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  if (depth !== 0) return undefined;
  items.push(value.slice(start).trim());
  return items.some((item) => !item) ? undefined : items;
}

function expandReferenceTarget(value: string): string[] | undefined {
  const group = sharedPrefixGroupPattern.exec(value);
  if (!group) return /[{}]/.test(value) ? undefined : [value];
  const members = group[2]!.split(",").map((member) => member.trim());
  if (!members.length || members.some((member) => !member)) return undefined;
  const targets = members.map((member) => `${group[1]}.${member}`);
  return targets.every(
    (target) => parseQualifiedReference(target) !== undefined,
  )
    ? targets
    : undefined;
}

/** Expand an array spelling or qualified shared-prefix group without resolving its targets. */
export function expandReferenceArraySyntax(
  value: string,
): string[] | undefined {
  const trimmed = value.trim();
  const array = /^\[\s*(.*?)\s*\]$/.exec(trimmed);
  let items: string[] | undefined;
  if (array) {
    const body = array[1]!.trim();
    items = body ? splitReferenceArrayItems(body) : [];
  } else if (sharedPrefixGroupPattern.test(trimmed)) {
    items = [trimmed];
  }
  if (!items) return undefined;

  const targets: string[] = [];
  for (const item of items) {
    const expanded = expandReferenceTarget(item);
    if (!expanded) return undefined;
    targets.push(...expanded);
  }
  return targets;
}

export function parseReferenceArrayPrefix(value: string):
  | {
      readonly references: QualifiedReference[];
      readonly suffix: string;
    }
  | undefined;
export function parseReferenceArrayPrefix(
  value: string,
  context: ReferenceContext,
):
  | {
      readonly references: QualifiedReference[];
      readonly suffix: string;
    }
  | undefined;
export function parseReferenceArrayPrefix(
  value: string,
  context?: ReferenceContext,
):
  | {
      readonly references: QualifiedReference[];
      readonly suffix: string;
    }
  | undefined {
  const arrayMatch = /^\s*(\[[^\]]*\])(?:\s*,\s*(.*))?\s*$/.exec(value);
  const groupMatch =
    /^\s*((?:@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*)\.\{[^{}]*\})(?:\s*,\s*(.*))?\s*$/.exec(
      value,
    );
  const match = arrayMatch ?? groupMatch;
  if (!match) return undefined;
  const references = context
    ? parseReferenceArray(match[1]!, context)
    : parseReferenceArray(match[1]!);
  return references ? { references, suffix: match[2] ?? "" } : undefined;
}

export function containsUnqualifiedStableId(value: string): boolean {
  const withoutQualifiedTargets = value
    .replace(
      /@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*\.\{[^{}]*\}/g,
      (group) => (parseReferenceArray(group) ? " " : group),
    )
    .replace(
      /@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)?/g,
      " ",
    );
  return /\b(?:FB|RK|ST|R|Q|I|A|T)\d+(?:[A-Z]\d?)*\b/.test(
    withoutQualifiedTargets,
  );
}
