# Workflow skill suite: research and assembly proposal

Date: 2026-10-01. This is a proposal, not a settled suite design.
The earlier workflow-cli and workflow-writing drafts remain unchanged.

## Goal and problem

The goal is one coherent engineering workflow, backed by repository-native artifacts.
The user should describe intent without choosing a sequence of slash commands.
The agent should choose useful methods and scale rigor to the work.

The current gap is coordination. Good skills exist, but they use different meanings of "spec",
different trackers, different approval rules, and different assumptions about tools.
Copying all of them would create competing routers and duplicate sources of truth.

Success means an agent can interview, preserve answers, plan work, design when needed,
implement, verify, and resume without losing human intent or manufacturing process.
The first implementation should prove this on real scenarios before adding more capabilities.

## Source inventory

[Full inventory](workflow-skill-suite-inventory.md) covers 88 upstream skill files.
[Machine-readable manifest](workflow-skill-suite-inventory.json) has pinned commits and source URLs.
There are 37 Matt Pocock files, 50 p-stack files, and one OpenClaw test-audit file.
The p-stack total includes principle skills and three automation skills.
It does not mean 50 independent user-facing commands belong in this suite.

Matt's sources provide composable interviews, domain modeling, task graphs, and two-axis review.
p-stack provides a mode router, specialized playbooks, and task-dependent engineering discipline.
OpenClaw contributes a test authoring gate, evidence-based audits, and subsystem campaigns.
The local code-spec contributes Survey, Correctness, Composition, and Verify.

Primary entry points: [Matt][matt], [p-stack mode][poteto], [test-audit][audit].
The local source is [code-spec][local-spec].
The sources were inventoried at fixed commits. They may change upstream later.

## Recommended first suite

Use one router and eleven leaves. Twelve skills total is a starting proposal, not a target.
Some optional procedures can remain references until they justify an independent skill.
Only restate-goals and adapted test-audit were added in this research pass.

| Skill              | Responsibility                                                | Main source          |
|--------------------|---------------------------------------------------------------|----------------------|
| workflow-mode      | Choose route and rigor; track stage and authorization         | p-stack mode         |
| restate-goals      | State intent, problem, success, and consequential uncertainty | New                  |
| workflow-planning  | Interview and update the Plan as answers arrive               | Matt grilling/domain |
| workflow-tasks     | Turn outcomes into verifiable tasks and real blockers         | Matt to-tickets      |
| workflow-spec      | Extract claims and design a durable contract when needed      | Local code-spec      |
| workflow-implement | Execute ready work; use meaningful test-first loops           | Matt implement/TDD   |
| workflow-verify    | Exercise the user flow and collect actual evidence            | p-stack verification |
| workflow-review    | Review intent fidelity, standards, and material risks         | Matt code-review     |
| test-audit         | Gate test authoring; audit redundant proof when in scope      | OpenClaw             |
| workflow-cli       | Read and mechanically edit artifacts                          | Existing draft       |
| workflow-writing   | Shape prose for readers and artifact purposes                 | Existing draft       |
| workflow-resume    | Recover stage, unresolved decisions, and evidence             | Matt/p-stack handoff |

Research, diagnosis, prototypes, performance, and delivery are conditional playbooks.
Arena, swarm, and adversarial panels are execution methods, not default stages.
Language guidance is loaded for relevant code only.
Keep teaching, social-review modes, bot UI, and external automations outside the first suite.

## Artifact ownership

| Artifact     | Owns                                                         | Does not own            |
|--------------|--------------------------------------------------------------|-------------------------|
| .plan        | Intent, outcomes, choices, constraints, open questions       | Execution status        |
| .task        | Bounded work, blockers, acceptance, progress evidence        | Copied design rationale |
| .spec        | Durable behavior, ownership, contracts, evidence lanes       | Backlog ordering        |
| Linked notes | Prior art, experiments, resources, large supporting material | Shadow decisions        |

Write information once. Use stable references across artifacts.
Do not require a new artifact for a factual question or a trivial copy edit.
Do not invent root fields for notes, research, or session history.

## Assembly and invocation

```mermaid
flowchart TD
    A[Request] --> B[Restate goal when needed]
    B --> C{Choose route and rigor}
    C -->|Unclear feature| D[Interview and update Plan]
    C -->|Known bounded work| E[Draft or select Tasks]
    C -->|Factual question| R[Read-only research]
    C -->|Defect| G[Reproduce and diagnose]
    D --> E
    G --> E
    E --> F{Durable contract needed?}
    F -->|Yes| S[Pre-code Spec]
    S --> T[Reconcile task scope and blockers]
    F -->|No| T
    T --> I[Implement a ready slice]
    I --> V[Verify behavior and evidence]
    V --> Q[Review standards and intent]
    Q -->|Needs repair| I
    Q -->|Verified| Z[Complete or deliver within authorization]
```

Test-audit runs before writing tests and during review when audit is in scope.
Writing and CLI mechanics support any artifact-writing stage.
Resume applies when picking up existing work, before choosing the next stage.

### Interview to Plan

1. Restate the user goal. Survey facts the agent can observe before asking the human.
2. Ask the next independent decision questions. Default to one to three, never a large dump.
3. After each answer, update the same Plan and check the artifact.
4. Recompute which decisions are ready to discuss. Keep dependent questions pending.
5. Stop when the work is defined enough to proceed. Keep remaining uncertainty visible.

Capture intent and outcomes first. Add decisions only for choices actually made.
Record real constraints separately from agent assumptions.
Keep a question's stable ID if other artifacts refer to it.
When it is answered, record the answer and resulting choice without inventing a schema field.
Do not serialize every conversational turn.
Keep long supporting dialogue in a linked note if useful.

Human-owned calls concern product behavior, preferences, risk acceptance, and authority.
Agent-owned work includes observable facts and routine reversible technical choices.
A material unanswered product call can block its dependent work; it need not block all work.
Do not require a ceremonial approval after each already-authorized update.

### Plan to Tasks

Use independently verifiable slices, with acceptance linked to Plan outcomes.
Represent ordering with actual blocking relationships, not the order of a prose list.
For wide changes, prefer an expand, migrate, contract sequence over artificial vertical slices.
Use phases for coherent stages. Use parent tasks for scope, not as a second ordering mechanism.
Reconcile tasks after Spec design reveals additional owners, constraints, or proof obligations.

### Task to pre-code Spec

Apply the gate per semantic slice, not once to every task in a large Epic.
Reuse an existing Spec when its boundary remains valid.

| Signal                                                            | Default              |
|-------------------------------------------------------------------|----------------------|
| State, lifetime, races, cancellation, or publication ordering     | Write or update Spec |
| Persistence, migration, compatibility, or external protocol       | Write or update Spec |
| Security boundary, authorization, or partial external effects     | Write or update Spec |
| New owner, public contract, or consequential failure behavior     | Write or update Spec |
| Copy edit or mechanical change with a sufficient settled contract | Skip new Spec        |

For an unclear case, state the reasoning in one sentence and inspect the boundary.
File count and line count are not sufficient scope measures.
A skipped Spec does not skip verification or acceptance.

Preserve the code-spec sequence: extract claims, survey reuse, establish correctness,
compose boundaries, and design proof. Use sections only when they carry useful information.
Keep proposed mechanisms labeled as proposals. Keep missing proof in open evidence lanes.
In the current language, pending requirements cannot be treated as accepted, proven contracts.
A review of design readiness is distinct from asserting executable proof.

### Execution, verification, and review

Work the ready frontier. Starting a task does not atomically claim it.
Parallelize only within host policy and authorization. Isolate overlapping code changes.
Serialize shared workflow graph writes through a coordinator or another demonstrated safe mechanism.
After integration, verify again against the assembled state.

Use one primary test owner per contract. Add another layer only for a distinct risk.
A regression must fail on pre-fix behavior for the intended reason.
Verification exercises the actual CLI, UI, service, or other user-visible boundary.
Review pins the diff base and checks standards separately from requirement fidelity.
Use diverse adversarial review for contested or risky changes, not every edit.
Do not mark a task done merely because an implementer reported completion.

## Auto-mode policy

The router selects workflow stages. It does not manufacture authorization.
Manual invocation of a leaf should also work without entering the whole mode.
Load only the selected playbook and the leaves needed for its current step.
Keep the routing state visible: objective, stage, artifacts, pending decisions, and next action.
Re-route after material scope changes. Skip process that adds no useful decision or proof.

| Request                      | Route                                                | Typical artifacts           |
|------------------------------|------------------------------------------------------|-----------------------------|
| Explain existing behavior    | Read-only investigation                              | Cited answer; optional note |
| Small known fix              | Reproduce, repair, verify, review                    | Existing task if useful     |
| Unclear feature              | Interview, Plan, Tasks, optional Spec, build         | Plan and task graph         |
| Cross-boundary feature       | Design and verification                              | Plan, Tasks, Spec           |
| Behavior-preserving refactor | Survey, refactor, verify contracts                   | Existing Spec/task          |
| Performance complaint        | Baseline, measurement, hypothesis, proof             | Task and linked evidence    |
| Long autonomous work         | Ready graph, explicit stop conditions, resume record | Existing artifacts          |

Mode persistence is a conversation convention; it needs testing in each supported host.
Do not assume Cursor's custom frontmatter, agent types, model files, or commands work elsewhere.
Do not copy hardcoded model defaults. Keep roles configurable and honor session model choices.
Do not inherit external chat-posting or merge permissions from an imported skill.

## Integration changes required

### Resolve competing meanings of Spec

Matt's to-spec creates a broad product/implementation brief on an issue tracker.
Our Plan owns that intent; our Spec owns a code-adjacent semantic contract.
Adapt to-spec synthesis into planning. Do not install a second competing Spec writer.
Adapt to-tickets to workflow Tasks instead of parallel issue files in .scratch.

### Port local code-spec syntax

The local skill still uses keys such as realized-by, enforced-by, and proven-by.
Current files use realized_by, enforced_by, proven_by, and typed @ references.
Its implements and depends guidance cannot be copied as current root fields.
Map provenance into supported references. Validate representative examples before adoption.
The source calls for a separate extraction skill; a clearly owned extraction step is needed.
Do not add another extraction artifact unless it carries information that the Spec cannot own.

### Reconcile approval and test policies

Matt's wrappers are explicitly invoked and some require confirmation before publishing.
Its grilling primitive waits for all branches and shared-understanding confirmation.
The proposed mode must preserve human decisions while allowing authorized incremental Plan updates.
Adapt wrapper rules into reusable leaves; do not call incompatible wrappers unmodified.

p-stack's TDD is selective; Matt's implementation flow leans on TDD at agreed test seams.
Use test-audit to choose valuable proof. Do not force a new test for every reversible prose edit.
Use real evidence even when a practical failing automated test is unavailable.

### Replace host and repository dependencies

p-stack references Cursor tools, model roles, external team-kit controls, and PR flows.
Use the current host's capabilities and repository gates instead.
OpenClaw audit references its test runner, crabbox, autoreview, and PR scripts.
The new test-audit adapts those to repository-owned commands and preserves the retention bar.

### Preserve human-readable evidence

p-stack's decision trail can inform task comments and linked evidence notes.
Do not require a parallel TSV decision authority when the Plan already owns the choice.
Keep progress separate from settled design. Keep unrun tests separate from proof.

## What exists after this research pass

- A complete pinned upstream inventory and a proposed assembly map.
- A new restate-goals skill for explicit understanding checks and material goal changes.
- An adapted test-audit skill with a campaign reference and preserved MIT notice.
- Earlier workflow-cli and workflow-writing drafts, unchanged in this pass.

The proposed router and other new leaves are not implemented or installed yet.
The source inventory is not an agent evaluation of the proposed assembled suite.

## Next design session

Start with the interview-to-Plan loop. It defines the handoff into everything else.
Use one real feature brief. Decide question cadence, Plan update behavior, and stopping criteria.
Then test minimal fixes, complex features, ambiguous intent, resumed work, and rejected Spec gates.
Measure wrong goal interpretation, lost answers, unnecessary artifacts, and false proof claims.

[matt]: https://github.com/mattpocock/skills
[poteto]: https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/SKILL.md
[audit]: https://github.com/openclaw/openclaw/blob/main/.agents/skills/test-audit/SKILL.md
[local-spec]: /Users/arpit/Developer/flow-state/.agents/skills/code-spec/SKILL.md
