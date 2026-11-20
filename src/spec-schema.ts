import { Schema } from "effect";

import type { SourceLine, SourceSpan } from "./parser.js";

export const SourceSpanSchema = Schema.Struct({
  start: Schema.Number,
  end: Schema.Number,
});

export const StableKindSchema = Schema.Literals([
  "R",
  "Q",
  "FB",
  "RK",
  "ST",
  "I",
  "A",
  "T",
]);
export type StableKind = typeof StableKindSchema.Type;
export type ReferenceKind = StableKind;

export const StableDeclarationSchema = Schema.Struct({
  kind: StableKindSchema,
  id: Schema.String,
  line: Schema.Number,
  context: Schema.String,
});
export type StableDeclaration = typeof StableDeclarationSchema.Type;

export const StableReferenceSchema = Schema.Struct({
  target: Schema.String,
  kind: StableKindSchema,
  id: Schema.String,
  line: Schema.Number,
  field: Schema.String,
});
export type StableReference = typeof StableReferenceSchema.Type;

interface RecursiveSpecLineNode {
  readonly content: string;
  readonly line: number;
  readonly indentation: number;
  readonly span?: SourceSpan;
  readonly contentSpan?: SourceSpan;
  readonly children: readonly RecursiveSpecLineNode[];
}

export const SpecLineNodeSchema: Schema.Codec<RecursiveSpecLineNode> =
  Schema.suspend((): Schema.Codec<RecursiveSpecLineNode> =>
    Schema.Struct({
      content: Schema.String,
      line: Schema.Number,
      indentation: Schema.Number,
      span: Schema.optionalKey(SourceSpanSchema),
      contentSpan: Schema.optionalKey(SourceSpanSchema),
      children: Schema.Array(SpecLineNodeSchema),
    }),
  );
export type SpecLineNode = typeof SpecLineNodeSchema.Type;

export const SpecHeaderSchema = Schema.Struct({
  status: Schema.Array(Schema.String),
  basis: Schema.Array(Schema.String),
  location: Schema.Array(Schema.String),
  realizedBy: Schema.Array(Schema.String),
  derivesFrom: Schema.Array(Schema.String),
  provides: Schema.Array(Schema.String),
  supersededBy: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type SpecHeader = typeof SpecHeaderSchema.Type;

export const RequirementSchema = Schema.Struct({
  id: Schema.String,
  line: Schema.Number,
  source: Schema.Array(Schema.String),
  must: Schema.Array(Schema.String),
  sourceFieldCount: Schema.Number,
  mustFieldCount: Schema.Number,
  supersedes: Schema.Array(Schema.String),
});
export type Requirement = typeof RequirementSchema.Type;

export const OpenItemSchema = Schema.Struct({
  kind: Schema.Literals(["Q", "FB", "RK"]),
  id: Schema.String,
  line: Schema.Number,
  description: Schema.String,
  descriptionContinuations: Schema.Array(Schema.String),
  assumes: Schema.Array(Schema.String),
  outcomes: Schema.Array(Schema.String),
});
export type OpenItem = typeof OpenItemSchema.Type;

export const InvariantSchema = Schema.Struct({
  id: Schema.String,
  line: Schema.Number,
  statement: Schema.String,
  requirementRefs: Schema.Array(Schema.String),
});
export type Invariant = typeof InvariantSchema.Type;

const StringFieldsSchema = Schema.ReadonlyMap(
  Schema.String,
  Schema.Array(Schema.String),
);

export const OperationSchema = Schema.Struct({
  name: Schema.String,
  signature: Schema.String,
  line: Schema.Number,
  fields: StringFieldsSchema,
});
export type Operation = typeof OperationSchema.Type;

export const CoverageRowSchema = Schema.Struct({
  requirementId: Schema.String,
  requirementRef: Schema.String,
  line: Schema.Number,
  enforcedByText: Schema.Array(Schema.String),
  enforcedBy: Schema.Array(Schema.String),
  provenByText: Schema.Array(Schema.String),
  provenBy: Schema.Array(Schema.String),
  openByText: Schema.Array(Schema.String),
  openBy: Schema.Array(Schema.String),
});
export type CoverageRow = typeof CoverageRowSchema.Type;

export const AttackDispositionSchema = Schema.Struct({
  kind: Schema.Literals(["blocked_by", "outcome"]),
  text: Schema.Array(Schema.String),
});
export type AttackDisposition = typeof AttackDispositionSchema.Type;

export const AttackSchema = Schema.Struct({
  id: Schema.String,
  line: Schema.Number,
  scenario: Schema.String,
  dispositions: Schema.Array(Schema.Literals(["blocked_by", "outcome"])),
  dispositionText: Schema.Array(AttackDispositionSchema),
});
export type Attack = typeof AttackSchema.Type;

export const SpecTestSchema = Schema.Struct({
  id: Schema.String,
  line: Schema.Number,
  description: Schema.String,
});
export type SpecTest = typeof SpecTestSchema.Type;

export const SpecSectionSchema = Schema.Struct({
  kind: Schema.Literals([
    "requirements",
    "open",
    "model",
    "invariants",
    "owner",
    "operations",
    "algorithm",
    "composition",
    "rules",
    "realization",
    "coverage",
    "attacks",
    "tests",
  ]),
  title: Schema.String,
  target: Schema.optionalKey(Schema.String),
  line: Schema.Number,
  entries: Schema.Array(SpecLineNodeSchema),
});
export type SpecSection = typeof SpecSectionSchema.Type;

export const ModelDeclarationSchema = Schema.Struct({
  name: Schema.String,
  line: Schema.Number,
  expressionLines: Schema.Array(Schema.String),
});
export type ModelDeclaration = typeof ModelDeclarationSchema.Type;

export const CompositionUseSchema = Schema.Struct({
  name: Schema.String,
  line: Schema.Number,
  fields: StringFieldsSchema,
});
export type CompositionUse = typeof CompositionUseSchema.Type;

export const CompositionBoundarySchema = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  line: Schema.Number,
  fields: StringFieldsSchema,
});
export type CompositionBoundary = typeof CompositionBoundarySchema.Type;

export const CompositionModelSchema = Schema.Struct({
  flow: Schema.Array(Schema.String),
  uses: Schema.Array(CompositionUseSchema),
  boundaries: Schema.Array(CompositionBoundarySchema),
});
export type CompositionModel = typeof CompositionModelSchema.Type;

const SourceLineSchema = Schema.Struct({
  number: Schema.Number,
  indentation: Schema.String,
  content: Schema.String,
  span: Schema.optionalKey(SourceSpanSchema),
  contentSpan: Schema.optionalKey(SourceSpanSchema),
});

export const SpecModelSchema = Schema.Struct({
  name: Schema.String,
  header: SpecHeaderSchema,
  sections: Schema.Array(SpecSectionSchema),
  lines: Schema.Array(SourceLineSchema),
  roots: Schema.Array(SpecLineNodeSchema),
  declarations: Schema.Array(StableDeclarationSchema),
  references: Schema.Array(StableReferenceSchema),
  requirements: Schema.Array(RequirementSchema),
  openItems: Schema.Array(OpenItemSchema),
  modelDefinitions: Schema.Array(ModelDeclarationSchema),
  invariants: Schema.Array(InvariantSchema),
  operations: Schema.Array(OperationSchema),
  composition: Schema.optionalKey(CompositionModelSchema),
  coverage: Schema.Array(CoverageRowSchema),
  attacks: Schema.Array(AttackSchema),
  tests: Schema.Array(SpecTestSchema),
  owners: Schema.Array(
    Schema.Struct({ name: Schema.String, line: Schema.Number }),
  ),
});
export type SpecModel = typeof SpecModelSchema.Type;

export type { SourceLine };
