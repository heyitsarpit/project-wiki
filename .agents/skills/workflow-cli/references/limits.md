# Current limits

## CLI boundaries

- Plans have no list/show route. Read their files.
- Plan objects and Spec body revisions require direct file edits.
- Task `work_type` is create-only. Spec lists accept no filters.
- If a request permits only CLI changes, report these limits. Do not invent command routes.

## Safe write rules

- Use stdin for one field per command. Multiple stdin fields are rejected before reading.
- Use named files for other fields. Multi-field text edits are supported.
- Create sibling tasks in the same phase. Do not add phases to work around task insertion.
- Spec statuses are `proposed`, `accepted`, and `superseded`.
- Revise Spec bodies directly. The CLI edits supported metadata only.

## Refused edits

- If `EDIT_UNEXPECTED_MODEL_CHANGE` occurs, verify that no changes persisted.
- Preserve the model guard. Report the input and source layout needed to reproduce the refusal.
- Direct edits remain available when allowed. Format and check afterward.

The task insertion, two-space field insertion, stdin, and help bugs from user tests are fixed.
