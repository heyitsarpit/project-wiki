export type SpecObjectKind = "R" | "Q" | "FB" | "RK" | "ST" | "I" | "A" | "T";
export type ArtifactKind = "spec" | "plan" | "task";

export interface QualifiedReference {
  readonly target: string;
  readonly artifactKind: ArtifactKind;
  readonly artifactId: string;
  readonly objectId?: string;
  readonly specObjectKind?: SpecObjectKind;
}

const identifier = "[A-Za-z][A-Za-z0-9_-]*";
const specObjectId = "(?:FB|RK|ST|R|Q|I|A|T)\\d+";
const planObjectId = "(?:O|D|C|Q)\\d+";
const orderedKey = "\\d+(?:[A-Za-z]\\d*)*";

export function parseQualifiedReference(value: string): QualifiedReference | undefined {
  const target = value.trim();
  const spec = new RegExp(`^@spec\\.(${identifier})\\.(${specObjectId})$`).exec(target);
  if (spec) {
    const objectId = spec[2]!;
    const kind = /^(FB|RK|ST|R|Q|I|A|T)/.exec(objectId)?.[1] as SpecObjectKind | undefined;
    return kind
      ? { target, artifactKind: "spec", artifactId: spec[1]!, objectId, specObjectKind: kind }
      : undefined;
  }

  const plan = new RegExp(`^@plan\\.(${identifier})(?:\\.(${planObjectId}))?$`).exec(target);
  if (plan) {
    return {
      target,
      artifactKind: "plan",
      artifactId: plan[1]!,
      ...(plan[2] ? { objectId: plan[2] } : {}),
    };
  }

  const task = new RegExp(`^@task\\.(${identifier})\\.T(${orderedKey})$`).exec(target);
  if (task) {
    return { target, artifactKind: "task", artifactId: task[1]!, objectId: `T${task[2]}` };
  }
  return undefined;
}

export function parseReferenceArray(value: string): QualifiedReference[] | undefined {
  const match = /^\[\s*(.*?)\s*\]$/.exec(value.trim());
  if (!match) return undefined;
  const body = match[1]!.trim();
  if (!body) return [];

  const targets = body.split(",").map((target) => target.trim());
  if (targets.some((target) => !target)) return undefined;
  const references = targets.map(parseQualifiedReference);
  return references.every((reference) => reference !== undefined)
    ? (references as QualifiedReference[])
    : undefined;
}

export function parseReferenceArrayPrefix(value: string):
  | {
      readonly references: QualifiedReference[];
      readonly suffix: string;
    }
  | undefined {
  const match = /^\s*(\[[^\]]*\])(?:\s*,\s*(.*))?\s*$/.exec(value);
  if (!match) return undefined;
  const references = parseReferenceArray(match[1]!);
  return references ? { references, suffix: match[2] ?? "" } : undefined;
}

export function containsUnqualifiedStableId(value: string): boolean {
  const withoutQualifiedTargets = value.replace(
    /@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)?/g,
    " ",
  );
  return /\b(?:FB|RK|ST|R|Q|I|A|T)\d+(?:[A-Z]\d?)*\b/.test(withoutQualifiedTargets);
}
