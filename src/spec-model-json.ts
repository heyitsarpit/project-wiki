import { Schema } from "effect";

import { SpecModelSchema, type SpecModel } from "./spec-model.js";
import {
  OperationSchema,
  CompositionUseSchema,
  CompositionBoundarySchema,
  SpecSectionSchema,
} from "./spec-schema.js";

const fields = Schema.Record(Schema.String, Schema.Array(Schema.String));

/** The legacy Spec inspection view, with map fields represented as JSON records. */
export const SpecModelJsonSchema = Schema.Struct({
  name: SpecModelSchema.fields.name,
  header: SpecModelSchema.fields.header,
  sections: Schema.Array(
    Schema.Struct({
      kind: SpecSectionSchema.fields.kind,
      title: SpecSectionSchema.fields.title,
      target: SpecSectionSchema.fields.target,
      line: SpecSectionSchema.fields.line,
    }),
  ),
  requirements: SpecModelSchema.fields.requirements,
  openItems: SpecModelSchema.fields.openItems,
  modelDefinitions: SpecModelSchema.fields.modelDefinitions,
  owners: SpecModelSchema.fields.owners,
  invariants: SpecModelSchema.fields.invariants,
  operations: Schema.Array(
    Schema.Struct({ ...OperationSchema.fields, fields }),
  ),
  coverage: SpecModelSchema.fields.coverage,
  attacks: SpecModelSchema.fields.attacks,
  tests: SpecModelSchema.fields.tests,
  composition: Schema.optionalKey(
    Schema.Struct({
      flow: Schema.Array(Schema.String),
      uses: Schema.Array(
        Schema.Struct({ ...CompositionUseSchema.fields, fields }),
      ),
      boundaries: Schema.Array(
        Schema.Struct({ ...CompositionBoundarySchema.fields, fields }),
      ),
    }),
  ),
});

export function modelJson(model: SpecModel) {
  return {
    name: model.name,
    header: model.header,
    sections: model.sections.map(({ kind, title, target, line }) => ({
      kind,
      title,
      ...(target ? { target } : {}),
      line,
    })),
    requirements: model.requirements,
    openItems: model.openItems,
    modelDefinitions: model.modelDefinitions,
    owners: model.owners,
    invariants: model.invariants,
    operations: model.operations.map((operation) => ({
      ...operation,
      fields: Object.fromEntries(operation.fields),
    })),
    coverage: model.coverage,
    attacks: model.attacks,
    tests: model.tests,
    ...(model.composition
      ? {
          composition: {
            flow: model.composition.flow,
            uses: model.composition.uses.map((use) => ({
              ...use,
              fields: Object.fromEntries(use.fields),
            })),
            boundaries: model.composition.boundaries.map((boundary) => ({
              ...boundary,
              fields: Object.fromEntries(boundary.fields),
            })),
          },
        }
      : {}),
  };
}
