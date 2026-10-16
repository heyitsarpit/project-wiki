# Upstream skill inventory

This is a source inventory and proposed disposition, not an installation list.
All entries have pinned source URLs and descriptions
in [the manifest](workflow-skill-suite-inventory.json).

Adapt: retain the behavior but change artifacts, tools, or invocation rules.
Merge: incorporate the useful discipline into an existing leaf or reference.
Conditional: load only for the relevant route. Defer: leave outside the first suite.

Inventory completeness does not mean every candidate was evaluated with agents.
Selected interview, task, execution, review, mode, and audit sources received closer inspection.

## Matt Pocock: 37 skill files

| Skill                         | Choice      | Target               |
|-------------------------------|-------------|----------------------|
| ask-matt                      | merge       | workflow-mode        |
| code-review                   | adapt       | workflow-review      |
| codebase-design               | merge       | workflow-spec        |
| diagnosing-bugs               | conditional | debug playbook       |
| domain-modeling               | merge       | workflow-planning    |
| grill-with-docs               | merge       | workflow-planning    |
| implement                     | merge       | workflow-implement   |
| implement-spec                | merge       | workflow-implement   |
| improve-codebase-architecture | conditional | architecture survey  |
| pr                            | conditional | delivery playbook    |
| prototype                     | conditional | prototype playbook   |
| research                      | conditional | research playbook    |
| retro                         | conditional | suite improvement    |
| setup-matt-pocock-skills      | replace     | workflow setup       |
| tdd                           | merge       | workflow-implement   |
| to-spec                       | adapt       | workflow-planning    |
| to-tickets                    | adapt       | workflow-tasks       |
| triage                        | conditional | issue intake         |
| wayfinder                     | merge       | workflow-planning    |
| wizard                        | defer       | human setup          |
| claude-handoff                | defer       | in-progress source   |
| loop-me                       | defer       | in-progress source   |
| setup-ts-deep-modules         | defer       | in-progress source   |
| writing-beats                 | defer       | in-progress source   |
| writing-fragments             | defer       | in-progress source   |
| writing-shape                 | defer       | in-progress source   |
| git-guardrails-claude-code    | defer       | unselected specialty |
| migrate-to-shoehorn           | defer       | unselected specialty |
| scaffold-exercises            | defer       | unselected specialty |
| setup-pre-commit              | defer       | unselected specialty |
| grill-me                      | merge       | workflow-planning    |
| grilling                      | adapt       | workflow-planning    |
| handoff                       | merge       | workflow-resume      |
| teach                         | defer       | teaching             |
| to-questionnaire              | conditional | async interview      |
| wait-what                     | conditional | clarify response     |
| writing-for-agents            | merge       | workflow-writing     |

## p-stack: 50 skill files

| Skill                                              | Choice      | Target                           |
|----------------------------------------------------|-------------|----------------------------------|
| automation/reproduce-and-fix-issues                | defer       | external automation              |
| automation/setup-benny                             | defer       | external automation              |
| automation/triage-issue-reports                    | defer       | external automation              |
| architect                                          | merge       | workflow-spec                    |
| arena                                              | conditional | alternative designs              |
| automate-me                                        | defer       | personalization                  |
| blast-radius                                       | merge       | workflow-review                  |
| bro                                                | defer       | social review                    |
| create-verification-skill                          | adapt       | workflow-verify                  |
| figure-it-out                                      | merge       | workflow-mode                    |
| how                                                | conditional | code survey                      |
| interrogate                                        | conditional | workflow-review                  |
| maintain-verification-skill                        | conditional | workflow-verify                  |
| make-bot-ui                                        | defer       | bot interfaces                   |
| no-comments                                        | conditional | workflow-review                  |
| poteto-mode                                        | adapt       | workflow-mode                    |
| principle-attack-the-premise                       | merge       | conditional principles reference |
| principle-boundary-discipline                      | merge       | conditional principles reference |
| principle-build-the-lever                          | merge       | conditional principles reference |
| principle-encode-lessons-in-structure              | merge       | conditional principles reference |
| principle-exhaust-the-design-space                 | merge       | conditional principles reference |
| principle-experience-first                         | merge       | conditional principles reference |
| principle-fix-root-causes                          | merge       | conditional principles reference |
| principle-foundational-thinking                    | merge       | conditional principles reference |
| principle-guard-the-context-window                 | merge       | conditional principles reference |
| principle-laziness-protocol                        | merge       | conditional principles reference |
| principle-make-operations-idempotent               | merge       | conditional principles reference |
| principle-migrate-callers-then-delete-legacy-apis  | merge       | conditional principles reference |
| principle-minimize-reader-load                     | merge       | conditional principles reference |
| principle-model-the-domain                         | merge       | conditional principles reference |
| principle-never-block-on-the-human                 | merge       | conditional principles reference |
| principle-outcome-oriented-execution               | merge       | conditional principles reference |
| principle-prove-it-works                           | merge       | conditional principles reference |
| principle-redesign-from-first-principles           | merge       | conditional principles reference |
| principle-separate-before-serializing-shared-state | merge       | conditional principles reference |
| principle-sequence-verifiable-units                | merge       | conditional principles reference |
| principle-subtract-before-you-add                  | merge       | conditional principles reference |
| principle-test-behavior-not-implementation         | merge       | conditional principles reference |
| principle-type-system-discipline                   | merge       | conditional principles reference |
| recall                                             | conditional | workflow-resume                  |
| reflect                                            | conditional | suite improvement                |
| setup-pstack                                       | replace     | workflow setup                   |
| show-me-your-work                                  | adapt       | workflow-resume                  |
| swarm                                              | conditional | delegation reference             |
| tdd                                                | merge       | workflow-implement               |
| teach                                              | defer       | teaching                         |
| technical-writing                                  | merge       | workflow-writing                 |
| typescript-best-practices                          | conditional | language guidance                |
| unslop                                             | merge       | workflow-writing                 |
| why                                                | conditional | rationale research               |

## OpenClaw: 1 skill files

| Skill      | Choice | Target     |
|------------|--------|------------|
| test-audit | adapt  | test-audit |

## Local source

The Flow State code-spec is another input. It is not yet copied into the suite.
Path: `/Users/arpit/Developer/flow-state/.agents/skills/code-spec/SKILL.md`.
Its Survey, Correctness, Composition, and Verify phases should be preserved.
Its artifact syntax and references need adaptation to the current workflow language.
