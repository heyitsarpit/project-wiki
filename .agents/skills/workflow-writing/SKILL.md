---
name: workflow-writing
description: >-
  Write and refine workflow Plans, Tasks, and Specs.
  Use for clear prose, prior art, outcomes, decisions, acceptance, and durable contracts.
  Excludes CLI operation and mechanical editing.
---

# Workflow writing

## General rules

- Lead with the point. Use short sentences and concrete verbs.
- Use bullets for independent facts. Number procedures. Use paragraphs for reasoning.
- Use tables for comparisons or cases with shared columns.
- Keep each fact in one authoritative place. Link instead of copying.
- Mark assumptions, proposals, decisions, and unresolved questions explicitly.

## Context and evidence

- Put context beside the claim or decision it explains.
- Add prior art when it affects the choice. State what to reuse, change, or reject and why.
- Cite actual sources. Separate observed behavior from desired behavior.
- Label unverified evidence. Do not invent research, test results, paths, or implementation claims.
- Include resources, notes, examples, and tables when they help the reader act.

These are prose choices within supported text blocks. They are not mandatory schema sections.
Do not invent top-level fields such as `research` or `resources`.
Do not create a fake decision merely to hold unrelated notes. Link a separate document when needed.
Keep source lines at most 100 characters. Preserve formatter-produced continuation whitespace.

## Tables

- Keep cells short. Count indentation in the 100-character line budget.
- Move long reasoning below the table. Avoid rows that the formatter must wrap.
- Check the formatted source. A valid file can still contain an awkward table.

## Choose the artifact

- Plan: why the work matters, desired outcomes, decisions, constraints, and uncertainty.
- Task: one bounded piece of work, starting context, dependencies, and acceptance.
- Spec: durable behavior, contracts, boundaries, and evidence.

Read only the relevant guide:

- [Plans](references/plans.md): intent, decisions, prior art, and open questions.
- [Tasks](references/tasks.md): scope, acceptance, progress, and handoff.
- [Specs](references/specs.md): requirements, contracts, evidence, and examples.

## Quality check

1. Can a reader state the intent without reading another artifact?
2. Are decisions distinguished from assumptions and questions?
3. Can a task's acceptance or a Spec's claim be checked?
4. Is supporting context useful, linked, and free of duplicate explanations?
5. Are examples and evidence truthful about what exists today?

Use the workflow-cli skill for paths, references, edits, formatting, and validation.
