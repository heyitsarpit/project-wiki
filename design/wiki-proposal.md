# Proposal: the workflow folder as a project's wiki

Status: proposed, 2026-11-09. Items the user decided are marked **decided**; everything else is proposed.
Related: [to-epic-proposal.md](to-epic-proposal.md) (its W1, links checked in all prose, is being built now and is
this proposal's base).

## Why

The flow-state v3 run (2026-11-07 to 2026-11-09) showed that the workflow folder is a project's memory between
sessions and agents, and most of what went wrong was a wiki failure:

- a decision credited to the user that an agent made, and proposed names written as final;
- the "calls for the user's read" list kept by hand, and stale for a day;
- three throwaway scripts written to answer "what cites this" and "does this cited check still exist";
- eight cited wrong implementations that no longer applied to the code;
- citations into a design document that was later deleted.

## Decided (the user, 2026-11-09)

1. **Links are first-class:** "anything can link to anything", and backlinks are derived.
2. **Superseded text is not a regular thing:** "a simple search would be fine for temporary work". No field, no
   record type.
3. **Decisions need no new keywords:** "they could just be structure in prose".
4. **No `page` artifact.**
5. **Code links:** yes.
6. **Skills get an entry point, so `skill:` links work.**
7. **A rendered view is for later.**
8. **Specs live next to their module or in the spec folder** (Q1: "next to module or in the spec folder"). Both are
   allowed: the Spec's `location` field and `spec.index` find it either way. Spec-wide records (the split, the change
   log, the check scripts) live in `workflow/specs/`.
9. **Skills roots: the project config, tentatively** (Q2: "project config maybe"). An ordered list set by
   `setup-workflow`; to confirm when L4 is built.
10. **No check for the decision convention** (Q3: "no"). It is a writing convention only.

## Proposed

### L1. Links everywhere, backlinks derived

Every addressable object can be linked from any prose in any artifact: plans and their outcomes, Specs and their
Requirements and Invariants, Epics and their notes, Tasks and their comments.

- **Links are stored once, where they are written.** Backlinks are never stored; they are derived (store facts,
  derive views).
- **`workflow refs <id>`** (existing for Specs) works for every id: everything that links to it, with file and line.
- **`workflow refs --dangling`** lists links to nothing; **`workflow refs --orphans`** lists objects nothing links to.
  `workflow check` fails on dangling links (W1); orphans are a report, not a failure.
- **A link to a nested object** uses its full id (`@spec.Turn.I15`, `@plan.Persistence.O5`), so a link means one
  object.

```text
// existing: link syntax                        // NEW: what the CLI derives
@plan.Persistence.O5                            workflow refs @plan.Persistence.O5
                                                  specs/core/Restore.spec:41      R6 derives_from
                                                  workflow/tasks/V3/epic.task:212 note 2026-11-09T04:02:00Z
```

### L2. Decisions as structure in prose

No new keywords. A decision is a paragraph with a fixed lead-in, inside the object it governs:

```text
    O5  Restore …                                         // existing outcome
        Decision (agent, 2026-11-09): reset per record, reported per definition.
        Why: resetting records that still decode loses data for no safety gain.
        Reverse: reset every record of the definition; one rule in the boot.
        User's read: pending.
```

- The lead-in is `Decision (user|agent, date):`. A user decision quotes the user's words. An agent decision gives
  `Why:`, `Reverse:` and `User's read: pending|done`.
- The read queue is a search: `workflow search "User's read: pending"`. No hand-kept list.
- No check: it is a writing convention only (decided item 10).

### L3. Code links

```text
code:packages/flow-state-v3/src/core/turn.ts            // NEW: a file
code:packages/flow-state-v3/src/core/turn.ts#admit      // NEW: a symbol in it
code:packages/flow-state-v3/prototypes/round-14/mutants-r15.ts#d78-old-id-stays   // a named test id
```

- `workflow check` resolves each: the file exists, and the text after `#` appears in it.
- `workflow refs` covers them, so "what cites this function" is one command.
- This catches what bit v3: a Spec citing a wrong implementation whose edit no longer applies.

### L4. An entry point for skills

`skill:NAME` (the convention decided earlier today, currently unresolved) becomes a link.

- **The project config names its skills roots** (for example `.agents/skills/`, `.claude/skills/`, or a suite path).
  `skill:policy-testing` resolves to `<root>/policy-testing/SKILL.md`; the first root that has it wins.
- `workflow check` fails on a `skill:` link to a skill no root has; `workflow refs skill:policy-testing` lists who
  applies or cites it.
- `skill:NAME#heading` links to a heading in that skill ("Audit a suite").
- Skills' own `metadata.applies` lists are links too, so a deleted skill shows up as dangling.

### L5. A home view

`workflow status` (NEW; derived, never stored): each Epic with its loop state and last notes, decisions with
`User's read: pending`, the ready queue, and counts of dangling links and orphans. It replaces hand-kept indexes and
resume blocks.

### Later

- **A rendered view** (`workflow render`): static HTML with links and backlinks, for reading the wiki in a browser.

## Not taken

A `page` artifact; a `superseded_by` field and a generated superseded list (search covers it); decision objects with
their own keywords (`judge`, `status`, `reviewed`, `supersedes`); glossary `term` objects.

## Open questions

None. Q1-Q3 are decided (items 8-10).

## Build order

L1 (extends W1) → L3 → L4 → L5. L2 is a writing convention: `to-loop`, `to-plan` and `to-spec` write decisions in
that shape. Render later.
