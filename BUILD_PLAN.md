# Build Plan and Decision Record

**Status:** Working draft with the T0 schema checkpoint completed. Settled semantics below are the implementation contract; serialized spellings and recommended lifecycle encodings shown in design/grammar are proposals unless explicitly marked settled.

## Current project baseline

The repository currently provides a line-oriented .spec parser, validator, formatter, and CLI with parse, check, and format operations. The design uses boundary-disambiguating indentation and keeps bare @ID references for same-file targets and qualified @ references for cross-file targets. Relationship collections are ordered arrays semantically, with shared-prefix brace expansion as a compact spelling. The normal reader will not retain obsolete pre-upgrade reference syntax.

The existing generic physical-line parser remains the shared syntax layer for .plan, .task, and .spec files. Typed models and validators assign artifact-specific meaning above its line tree; this design does not add a second physical-line parser.

## Settled decisions

### Artifact model and hierarchy

- The artifact kinds are .plan, .task, and .spec.
- The flow is PLAN → TASK graph → just-in-time technical design → SPEC → CODE.
- A plan records outcomes, decisions, constraints, and open questions. Addressable plan objects use O, D, C, and Q IDs.
- An Epic is a top-level work stream. Epics cannot nest. Every regular task belongs to exactly one Epic and one phase.
- A task may have child tasks. Parentage, blocking dependencies, and non-blocking provenance/context are distinct relationships.
- A task's phase is a single-valued attribute, not a hierarchy level. Parent and child tasks may be in different phases of the same Epic.
- .spec files record durable technical expectations near code. A spec is derived in service of work, not owned by a task, and can outlive that task.
- The high-level cross-artifact reference direction is:
  - Prose may link any object; links must resolve.
  - Typed fields: TASK derives_from/satisfies → PLAN; SPEC derives_from → PLAN and TASK

### Files and discovery

- The standard workflow/plans and workflow/tasks folders are recursively included.
- Plans live at workflow/plans/<plan-id>.plan.
- Each Epic is a directory at workflow/tasks/<epic-id>/, with an epic.task metadata file.
- Each phase has one task file containing all tasks in that Epic phase: workflow/tasks/<epic-id>/<phase-id>.task.
- .spec files remain distributed beside relevant code. Discovery scans candidate .spec files independently of workflow/spec.index, pruning `.git/`, `node_modules/`, `dist/`, `src/language/generated/`, and `test/fixtures/`; it does not follow symlinked directories. Same-basename specs are allowed because paths, not basenames, identify files.
- The repository root workflow/spec.index contains only sorted, newline-separated, POSIX repository-relative file paths. It contains no IDs or other metadata. Index repair preflights candidate specs for parse/local-schema errors and duplicate spec IDs, then writes atomically; any preflight error leaves the index unchanged. Cross-file reference lookup and graph validation belong to T2A.
- A reference resolves by logical ID through repository discovery, not by embedding the source file path.

### Grammar and examples

- Indent only where sibling fields or section boundaries need disambiguation; flatten singleton direct fields at the true file root.
- Epic files start with `epic <id>`; the title, status, and relationship fields follow at column zero. There is no kind field and no E suffix.
- Phase files start with `phase <phase-id>`; the title and `tasks` section also begin at column zero. Task IDs indent four spaces under `tasks`; each task's fields indent eight spaces, and multiline task values indent twelve spaces.
- Each task is a short ID heading followed by a separate title field. Its Epic and phase come from its directory and file.
- A `.spec` may contain multiple root-level `owner <service>` sections. `owner` identifies a service and its owned runtime state; it is not a unique document-owner field. Each service may state its lifetime and state, then place its own invariants under an `invariants` subsection. Invariants are never a standalone top-level section.
- For titled ID headings, use exactly two spaces between the ID and title. Child content begins in the title-aligned column; for example:

          R1  Stable claim identity
              must Every claim ...

  Workflow task IDs remain followed by the separate `title` field unless the user broadens that rule.

- Indent multiline content only as needed to preserve field ownership and distinguish sibling or section boundaries. Preserve authored line breaks and blank lines, including algorithm steps.
- Relationship fields carry ordered arrays semantically. A shared-prefix brace group expands to the same ordered references; for example, `derives_from @plan.RebuildWorkflow.{D1,C1}` is equivalent to `[@plan.RebuildWorkflow.D1, @plan.RebuildWorkflow.C1]`. Parentage has a maximum of one parent; blocker, provenance, satisfaction, and spec trace collections may have multiple references.
- A regular task has exactly one title, status, and priority. Optional scalar fields occur at most once. Labels use one array-valued field, `labels [value1, value2]`, and repeated singular label fields are invalid. Dated comments may repeat. Each relationship collection is one semantic array-valued field, even when it contains one target.
- In a `.spec`, `argument` content belongs to the operation that accepts it; it is not a top-level section.
- Align key/value attributes within a sibling group in the gofmt-style layout approved in the before/after examples.
- A task has at most one assignee. Claiming or assigning a task sets that assignee; v1 has no lease or renewal fields.
- An Epic has exactly one title and status. Its optional description and relationship collections occur at most once each.
- An Epic may carry its loop (design/to-epic-proposal.md, W2; deleted, in git at ee6cb05): `skill`, `run`, `instructions`, `cadence`, `stops`, each at most once and in that order after the contract fields, then append-only `note <timestamp>` entries with plain-text bodies.
- A tombstone retains its task ID and title and has one non-empty deletion reason. Tombstones resolve references, satisfy blockers, and are excluded from active-work progress.
- Use lowercase snake_case for every serialized syntax keyword and field key, including `derives_from` and `blocked_by`. Grammar sketches and examples must preserve the relationship meanings and cardinalities in this decision record.

### Schema and parser ownership

- Effect v4 `Schema` is the single source of truth for runtime schemas and inferred TypeScript model types for plans, Epics, phases, tasks, and specs. Schema owns field shape, scalar types, enumerations, and cardinality. Separate handwritten checks must not repeat those same rules; domain validation keeps graph, hierarchy, reference direction, cycle, and repository invariants that are not local schema constraints.
- Langium owns physical source parsing and source spans for `.spec`, `.plan`, and `.task`. Each artifact codec projects its parsed source layout into JSON-shaped in-memory values, decodes once with Effect `Schema`, and carries source spans through projection so schema and domain diagnostics retain repository paths and source locations. Do not add a second physical-line parser or a second interpretation of the same artifact fields.
- The artifact codec is the sole path for each artifact kind: parse → project → Schema decode → domain admission → Schema encode → canonical format. Intermediate values stay in memory; no stringify/parse hop is required, and on-disk artifacts remain canonical text. Parse, format, create, edit, link, rename, and migration code reuse these codecs instead of maintaining separate parsers or serializers.
- T2D consolidates this codec path; acceptance covers parse/project/decode/encode/format round trips for `.spec`, `.plan`, and `.task`, preserving diagnostics, source locations, authored multiline content, and formatter idempotence.
- Cross-file graph validation, readiness, ordering, and progress remain plain functions over schema-admitted models. Effect owns filesystem and repository-lock coordination; it does not replace or wrap pure validation algorithms as effectful services.
- Pin the `effect` package to `4.0.0-rc.112`, matching the current `/Users/arpit/Developer/flow-state/package.json` and `nub.lock`. Revisit that exact pin only if focused compatibility evidence from this project or official Effect v4 documentation supports changing it.
- Effect v4 Schema reference: [official introduction](https://effect.website/docs/v4/schema/introduction).
- These boundaries do not change the approved artifact layout, relationship model, or pre-release CLI grammar.

### Stable IDs and ordering

- Logical IDs remain stable; changing the meaning of an artifact does not silently renumber its IDs.
- Task keys use T plus an ordered key. The sequence T1, T1A, T1B, T2 allows insertion without renumbering; deeper insertions such as T1A1A2B are allowed.
- Phase keys use the same ordering pattern with a P prefix: P1, P1A, P1B, P2.
- Task IDs are unique across all phase files in one Epic. Task and phase keys determine display order, not prerequisite order. Dependencies alone determine readiness.
- CLI creation recommends the next available key. Existing keys are never renumbered.
- A phase title rename keeps its ID. Changing a phase ID changes the phase filename and updates affected metadata atomically. A phase can be removed only when empty.

### References and graph behavior

- Every logical reference starts with @. A bare @<logical-id> always targets an object declared in the current source file (for example @T1, @D2, or @R1); it never falls back to repository-wide lookup. Qualified references use existing object notation, such as @plan.RebuildWorkflow.O1 or @task.RebuildWorkflow.T1A, and may resolve to this file or another file.
- The parser accepts bare and qualified reference forms. If a qualified reference resolves to the current source file, canonical formatting emits @<logical-id>; a cross-file reference remains fully qualified. Qualified same-file references remain readable for compatibility.
- Relationship collections use arrays, for example [@R1, @R2] for same-file targets and [@plan.RebuildWorkflow.O1, @task.RebuildWorkflow.T1A] for cross-file targets.
- Renaming a logical ID rewrites all affected references as one atomic operation with a preview.
- The initial relationship model represents:
  - parent/child grouping;
  - blocking dependencies, which gate readiness;
  - non-blocking provenance/context, which do not gate readiness;
  - links from tasks to plan outcomes they satisfy.
- The initial relationship kinds are closed: parent, blocker, provenance, satisfaction, and spec traceability. There is no user-extensible edge-kind registry.
- A task may have at most one parent in the same Epic; parent and child may belong to different phases. Task blockers may target repository tasks. Epic blockers are arrays of task references; every task in that Epic inherits each Epic blocker.
- Provenance and satisfaction are not blockers. A task's provenance references plans; satisfaction references plan outcomes. Prose may link any object.
- A parent task's status is stored explicitly. Progress counts unfinished leaf tasks once; parent rows are not counted again. Tombstones do not count as active work and satisfy blockers. Progress includes a status breakdown.
- Sibling tasks are parallel by default. Parent or Epic blockers also make descendants not ready.
- Ready and blocked are computed from task status, blockers, ancestors, Epic lifecycle, and defer dates; they are not manually set statuses. Parent and blocking cycles are invalid. Human-readable output is the default; read commands also support JSON, with diagnostics on stderr.
- .spec may reference local declarations, plans, and tasks. .task provenance/satisfaction may reference plans but not specs; parent/blocker fields reference tasks. Prose may link any object.

### .spec upgrade

- Keep the spec Name header, local declaration IDs, section structure, boundary-disambiguating indentation, and surrounding Markdown behavior.
- Use exactly two spaces between a titled ID and its title; align child content as in the approved form:

          R1  Stable claim identity
              must Every claim ...

  Workflow task IDs continue to use their separate `title` field.

- References to objects declared in the same .spec use bare @<logical-id> references, such as @R1; qualified same-file references are accepted on input and canonicalized to that form. References targeting other files retain the existing qualified @plan... and @task... notation.
- Reference collections are ordered arrays semantically. Shared-prefix brace groups expand to ordered arrays, for example `derives_from @plan.RebuildWorkflow.{D1,C1}`.
- A .spec has one optional top-level `derives_from` array. Its entries may mix fully qualified plan and task references, for example [@plan.RebuildWorkflow.O1, @task.RebuildWorkflow.T1A].
- A .spec may contain multiple root-level `owner <service>` declarations. Each declaration describes one service's owned runtime state, and may define its `lifetime`, `state`, and nested `invariants`; invariants are scoped to that service, and a standalone top-level `invariants` section is invalid. Operation `argument` content belongs under its operation declaration.
- Local declaration links use bare @<logical-id> references or arrays of them. coverage.proven_by contains only local @<test-id> references.
- Other .spec field cardinalities remain syntax proposals unless listed here.
- Preserve path metadata such as location and `realized_by` as paths, not logical object references.
- Do not support obsolete pre-upgrade reference syntax in the normal parser. For compatibility, accept the previously qualified same-file spelling and format it back to bare @<logical-id>.
- Provide a one-time migration for older reference syntax. It recognizes unambiguous existing references, previews every file, and refuses all writes if any reference is ambiguous. Migration writes atomically.

### Task model

- Follow Beads' task graph behavior while keeping records repository-native, human-editable, and directly editable.
- A regular task has a stable ID, title, explicit status, and priority. Optional fields include description, acceptance criteria, work type, assignee, `defer_until` date, the array-valued labels field, and dated comments. Labels use one array-valued field, labels [value1, value2]; repeated singular label fields are invalid. Estimates and fixed due dates are deferred from v1.
- Task statuses are exactly draft (being prepared), open (not started; readiness depends on dependencies), in_progress (active), review (awaiting review), done (complete), and tombstone (deleted but retained for references/cleanup). An Epic's lifecycle is separate from task status. Settled policy: Epics are closed or archived, not removed while they contain tasks. Recommended schema proposal: active, closed, and archived Epic states, with closed and archived Epics having no ready descendants. This proposal does not rewrite task statuses; detailed lifecycle transition rules remain an implementation choice.
- Task `priority` values are `low`, `medium`, `high`, and `max`, from lowest to highest urgency. Phase IDs such as P1 and P1A remain identifiers, not priority values.
- Readiness and blocked state are computed. `task next` is ordered by priority (`max`, `high`, `medium`, `low`) and stable task key second.
- Support dependency add/remove, ready and blocked queries, claims/assignment through the single-valued assignee field, search and filters, parent/child trees, and Epic/phase progress. Claims have no lease or renewal fields in v1.
- One-time JSON data import/export supports portability through a data envelope distinct from the CLI command request/result protocol. Ongoing synchronization, external integrations, conditional workflow gates, and wait-for-all gates are outside the first CLI release.
- Deleting a task retains an ID-preserving tombstone with title and reason. Tombstones resolve references and count as complete for blockers. --cleanup opts a tombstone into automatic purge once no incoming reference of any kind remains; a cleanup sweep finds eligible tombstones.
- Epics are closed or archived, not removed while they contain tasks. A phase is removable only when empty.
- An Epic is a top-level work stream with its own lifecycle status and optional blocker array. Epic blockers are task references and gate every task below that Epic; this does not add an Epic task status or a new task status.

### Approved artifact syntax and formatting

The user reviewed and approved before/after examples for .plan, .task, and .spec artifacts. These spellings and layout rules are now part of the implementation contract:

- Use lowercase snake_case for every serialized syntax keyword and field key across .plan, .task, and .spec, including `derives_from` and `blocked_by`.
- Old uppercase or hyphenated field spellings and legacy `P0`–`P4` values in a task `priority` field are invalid artifact syntax. Runtime parsing provides no aliases. The upgrade edits only repository-owned fixtures and examples; it does not rewrite arbitrary user files.
- The task `priority` attribute uses `low`, `medium`, `high`, and `max`, from lowest to highest urgency. In repository-owned fixtures and examples, map old values P0=max, P1=high, P2=medium, and P3/P4=low. This mapping applies only to the attribute; phase IDs such as P1 and P1A keep their spelling and identity.
- Relationship values are ordered arrays semantically. A shared-prefix brace group is shorthand for the corresponding ordered array; for example, `derives_from @plan.RebuildWorkflow.{D1,C1}` expands to `[@plan.RebuildWorkflow.D1, @plan.RebuildWorkflow.C1]`. It does not change relationship kind, direction, or cardinality.
- Indent only where sibling fields or section boundaries need disambiguation. Flatten singleton direct fields at the true file root. Preserve authored multiline content and blank lines.
- Every field in `.plan`, `.task`, and `.spec` can span multiple physical lines. Keep each formatted line at or below 120 columns (raised from 100 on 2026-11-09); wrap values into indentation-aligned continuation lines without a visible trailing marker. Wrap bracket arrays one item per continuation line, and align inline-value continuations under the value.
- A trailing separator space before a same-indent continuation marks a formatter soft word wrap; preserve that space as parser data. If the separator run extends past a 120-column soft-wrap line, emit its remainder as whitespace-only rows: full rows up to 120 columns and at most one partial row. Each row starts at the continuation value column; resume text at that same column. Fold those rows only after the exact-width trailing-separator cue. Ordinary blank lines remain paragraph breaks.
- An exactly 120-column line followed by a continuation indented one column deeper marks a hard token split. The one-column-deeper layout is reserved for token splits, so authors should express a hard line break with a same-indent, uncued continuation. Same-indent uncued continuations preserve authored hard line breaks. Trailing spaces are intentional parser data and must survive whitespace cleanup.
- Emit TASK fields in this canonical order, skipping absent fields: `title`, `status`, `priority`, `parent`, `blocked_by`, `derives_from`, `satisfies`, `work_type`, `assignee`, `labels`, `defer_until`, `description`, `acceptance`, `comment`, `deleted_at`, `deletion_reason`, `cleanup_when_unreferenced`. Preserve authored order among repeated dated `comment` entries. This artifact width is separate from the Vite+ source formatter width.
- Keep epic metadata fields, phase titles, and the `tasks` section at column zero. Within `tasks`, indent task IDs by four spaces, task fields by eight spaces, and multiline field bodies by twelve spaces. In `.spec`, owner service sections may repeat at column zero; owner fields indent four spaces and owner invariants indent eight spaces.
- Titled ID headings use exactly two spaces between the ID and title. Child content follows the approved alignment, for example:

          R1  Stable claim identity
              must Every claim ...

  Workflow task IDs continue to use the separate `title` field.

- Align key/value attributes in the gofmt-style layout shown in the approved examples.

### Repository consistency and write guarantees

- Effect owns filesystem and repository-lock coordination. Every workflow repository mutation uses one repository-scoped writer lock acquired before discovery and the initial repository snapshot. Hold it through proposed-state construction, full-repository validation, and commit. A queued writer takes a fresh discovery/snapshot only after it acquires the lock; it never validates a snapshot captured while waiting. State-derived dry-run previews use the same lock while producing their preview, then release without writing.
- Use a persistent per-user lock file named by `sha256(realpath(repositoryRoot))` under `$XDG_STATE_HOME/workflow/locks` (default `~/.local/state/workflow/locks`) and acquire it with nonblocking OS `flock` retries. Never truncate, unlink, or replace the lock inode, and never infer stale ownership from a PID or age. A process exit releases the OS lock while leaving the file in place; linked worktree roots have separate locks. This relies on local-filesystem advisory-lock behavior; `flock` does not guarantee coordination over NFS.
- Release the lock after success and every handled failure path. A lock acquisition failure is an operational error and leaves repository files unchanged. The lock serializes workflow writers; expected-content/preflight checks remain in place to detect edits by non-cooperating external writers. Waiting is cancellable, but once a writer enters the critical section it finishes before releasing the lock. Tests verify the selected mechanism across processes and after termination; do not assume `finally` cleanup runs after a crash or promise crash-safe release without evidence for the selected mechanism.
- Use one shared text comparator for observable path, identifier, diagnostic, cycle, and readiness ordering: lexicographic Unicode-scalar ordering, with no locale collation. Use the natural T/P key order for task and phase IDs (for example, T1, T1A, T1A1, T1B, T2 and P1, P1A, P1B, P2) before applying any text tie-breaker. Do not let host locale change output order.
- Core code owns repository-check composition and returns structured results/diagnostics. The CLI parses arguments and renders those results; it does not independently compose discovery, Langium parsing, Schema decoding, and graph validation.
- File transactions stage changes and attempt best-effort rollback when a commit failure is caught. If rollback is incomplete, report that explicitly and preserve recoverable backups or unexpected concurrent content; never report success or silently overwrite that content. The current transaction has no journal and is not crash-atomic across multiple paths: process termination or power loss between path changes can leave a partial state and stage/backup files. The supported guarantee is rollback on handled failures, not automatic recovery after a crash. Document this boundary and the safe manual inspection/recovery steps; do not claim crash atomicity.
- After an interrupted transaction, stop workflow writes. Do not automatically remove `.codex-*.tmp` or `.codex-*.bak` files. Inspect each target and sibling stage/backup against version control and any known pre-transaction state; preserve unexplained or externally changed content. Restore only from a verified source, run `workflow check` once repository contents are coherent, and retry only after it passes. There is no supported automatic crash-recovery command in v1.

### Shared repository and application architecture (T2E–T2F)

- Extend the existing immutable `CheckedRepositorySnapshot` as the single checked repository view. Do not introduce a parallel public `RepositoryView` type. Build it from one discovery/source snapshot; retain admitted artifact models, complete sorted diagnostics, validated `workflow/spec.index`, and reusable graph/query indexes for that snapshot.
- Read-only commands consume that checked view. They do not rediscover files, decode artifacts, or rebuild graph indexes independently. Invalid repositories return complete diagnostics and no partial query rows. Build each reusable index at most once per view; query work remains O(artifacts + links), within T2C.7's operation-count and write-safety budgets.
- Route application behavior through one typed `WorkflowApplicationService`. Effect `Schema` defines and infers request and result types; argv and explicit `--json` are transport adapters that produce the same typed request and render the same checked result envelope. Do not replay JSON through argv or use unvalidated `Schema.Unknown` for known operation payloads, data, or diagnostics. Preserve resolved repository root and optional `requestId` on every handled JSON response.
- Route every state-changing operation through one repository mutation coordinator: acquire lock → take fresh discovery/snapshot → build checked view → produce a pure proposed `FileChange[]` → validate the proposed repository view → apply the existing guarded transaction → verify its postcondition and return its structured result. Create, edit, link, rename, index repair, migration, cleanup, and data import share this path; no per-command lock/snapshot/transaction orchestration or second transaction implementation.
- VS Code language features share a versioned `DocumentAnalysis` built from the artifact codec and source ranges. Definition, hover, semantic tokens, reference styling, and diagnostics consume the same analysis; repository-wide resolution uses the checked view. The client extension registers editor contributions and must not add a competing workflow parser.
- Preserve performance through reuse and bounded work, not by weakening consistency: one discovery/admission/index build per read view; one lock/snapshot/proposal/validation/transaction sequence per write; retain documented full-snapshot transaction rechecks and non-cooperating-writer drift detection.

### Core graph and source-snapshot scale (T2C.7)

- This revisable performance slice targets expected O(tasks + links) graph validation/readiness work. Build an Epic index instead of scanning all Epics for each task, and propagate ancestor gates instead of independently walking each task's ancestor chain.
- Add a deterministic 1,024-task scale regression: a 512-task-deep parent chain plus 512 tasks distributed across 64 Epics. Assert exact per-task readiness, Epic/phase progress, and ready ordering. Instrument task/link visits, Epic-index probes, and ancestor propagation; enforce a fixed linear budget of at most `16 * (tasks + links)` visits/probes, no more than one Epic-index probe per task, and no more than one propagation per parent edge. Do not use a wall-clock threshold.
- Add a deterministic transaction/source-snapshot scale case with 16 transaction targets. Record `2T + 2` (34 passes at `T = 16`) specifically for `applyFileTransaction`'s full-snapshot callback rechecks. Instrument snapshot capture and pre-transaction full scans separately from callback rechecks; `cleanupTombstones` also takes an initial snapshot and one pre-transaction full assertion, which belong in those separate counts. Fail on accidental extra full-repository scans within each category. Retain drift checks for changed non-target source bytes and changed candidate-path inventory.
- These snapshot passes are a write-safety tradeoff: full passes detect source-content and repository-discovery changes by non-cooperating writers. Do not reduce or skip them to meet a performance target unless equivalent drift detection is proved and reviewed; this scale task must not weaken write safety.

### CLI construction

- Build the CLI parser and command tree with `effect/unstable/cli` from the pinned `effect@4.0.0-rc.112`: `Command`, `Argument`, `Flag`, and `Command.runWith`. Verify the API against the local pinned package and `/Users/arpit/Developer/flow-state/packages/flow-state/src/cli/index.ts`, which uses the same import and runner; do not base implementation choices only on current website documentation.
- Pre-release CLI grammar: expose common actions as top-level routes (`init`, `check`, `list`, `next`, `show`, `refs`, `edit`, `create`, `link`, `unlink`, `format`, `index`, `cleanup`, `migrate`, `export`, and `import`). Keep only the route-specific nesting shown in help: `list <task|epic|spec>`, `create <plan|epic|phase|task|spec>`, and `migrate spec-refs`. This supersedes the earlier five-family dispatcher direction; the package is not published.
- Preserve the settled argv forms and `--root` behavior. Human output remains the default. `--json` emits one machine-readable result to stdout, including check diagnostics. Exit mapping: success, help, and version are `0`; invalid repository/content, lock/transaction/other operational failure, conflict, and `repair format --check` finding changes are `1`; malformed/unknown commands and invalid/missing arguments are `2`. A JSON check with invalid content keeps its diagnostic result on stdout while returning `1`.
- T3D target behavior uses Effect v4 Schema from the pinned `effect@4.0.0-rc.112` to infer and validate versioned JSON request/result unions. The argv and JSON adapters translate to the same typed `WorkflowApplicationService`; both transports share application behavior. This protocol is not part of the current runtime until T3D is implemented.
- JSON stdin requests require an explicit `--json` flag: `workflow --json` reads one versioned request from stdin. Piped stdin alone never switches the CLI into protocol mode. Existing argv commands such as `workflow check --json` stay on the argv adapter and emit the same versioned result envelope.
- Use one flat `op` discriminator (for example, `query.list`), a common `root`, and command-specific `input`; responses carry `version`, `op`, `root`, `ok`, and `data` or a structured `error`. `requestId` is optional and is echoed only when supplied. Keep T3C's one-time data import/export envelope distinct.
- Example: `workflow --json < request.json` with `{"version":1,"op":"check","root":"/repo"}` on stdin returns `{"version":1,"op":"check","root":"/repo","ok":true,"data":{"diagnostics":[]}}` on stdout.
- Keep stored `.spec`, `.plan`, and `.task` artifacts as human-readable text on their Langium and artifact-codec path. T2D owns artifact encode/decode; Effect Schema for the CLI JSON protocol does not replace artifact parsing or formatting. T3C's one-time JSON data import/export envelope remains separate from the CLI command protocol.
- T3D freezes the typed request/service contract before unfinished route work fans out. Query operations use the T2E checked view; mutations use the T2F coordinator. T3D also adapts and verifies existing argv routes, including query behavior. Remaining T3A/T3C routes may proceed in parallel only after T2D–T2F and T3D are integrated.
- Concrete request/result examples and the explicit `--json` activation rule are recorded under “CLI construction”; T3D must schema-validate both the stdin request and the shared result envelope.
- Add help, version, invalid-argument, repository/content failure, operational failure, conflict, and format-check scenarios asserting argv, stdout, stderr, and exit code. Effect CLI owns parsing/help dispatch; command handlers preserve the core/CLI boundary above.
- T3.1 is the existing dispatcher/output bootstrap, and T3.2 is its initial read-only check integration. After T3.2 is integrated, T2C.4 extracts the shared check service; T2C.6 then refactors the existing T3.1 dispatcher to Effect CLI and migrates T3.2 through the typed command tree. Complete T2C.6 before implementing T3.3/T3.4 or T3D. Complete T2D–T2F before expanding T3D beyond its check slice or adding remaining T3A/T3C routes.

### Revisable implementation defaults

These document the current v1 graph-query behavior. They are revisable implementation defaults, not settled artifact-schema or Epic lifecycle decisions.

- A task is ready only when its own status is `open`, it has no children, and its Epic has exactly one record with status `active`. A task's own blockers, blockers on each ancestor task, and Epic blockers all gate readiness; each blocker is satisfied only by a target task whose status is `done` or `tombstone`. A parent's status does not itself gate a child's readiness.
- `defer_until` is inclusive: a task remains deferred before that date and may become ready on the date itself, assuming its other gates pass.
- Epic and phase progress count each non-tombstone leaf once. Tombstone leaves are reported separately and excluded from total, unfinished, finished, and status counts. A non-tombstone leaf is finished when `done`; every other status counts as unfinished. Phase leaf checks use the repository-wide parent graph, including children in other phases.
- Graph query APIs for task readiness, next task, and Epic/phase progress validate the full repository snapshot before computing a result. Any repository validation diagnostic, including parse/schema, identity, reference, or cycle errors, causes `InvalidRepositoryError` with diagnostics; queries do not return partial results for an invalid repository.

## Build procedure

1. Finalize the core artifact model, grammar, IDs, references, graph semantics, repository discovery, validation, and formatting.
2. Implement and stabilize that core infrastructure.
3. Map and build the product features through the workflow CLI. Each capability should have a human-editable file representation and a corresponding CLI operation or query.
4. Keep the decision record and examples current as decisions are added or revised.
5. Add deterministic seeded property/fuzz cases before each corresponding implementation slice; demonstrate the new property/regression failing before production edits. Use these in-memory boundaries: `syntax-multiline`, `schema-diagnostics`, and `reference-graph`; temporary-repository boundaries: `checked-reference-graph`, `cli-argv-path`, `repository-lock`, `transaction-fault`, and `coordinator-transaction-fault`. Case indices are zero-based. Routine profile: for each seed `[1, 24301, 12648430]`, run cases `0..63` at each in-memory boundary, `0..3` at `checked-reference-graph`, and `0..3` at each other temporary boundary (20 temporary cases per seed; 60 total), adding at most 10 seconds to routine checks: 576 in-memory + 60 temporary = 636 cases. Extended profile: for each seed `1..64`, run cases `0..999` at each in-memory boundary, `0..15` at `checked-reference-graph`, and `0..127` at each other temporary boundary (528 temporary cases per seed; 33,792 total), capped at 120 seconds: 192,000 in-memory + 33,792 temporary = 225,792 cases. Print seed, boundary, and case index on failure; minimize counterexamples and retain them under `test/fixtures/fuzz/`. Replay an exact case with `nub run fuzz --seed=24301 --boundary=schema-diagnostics --case=17`.

The core grammar and infrastructure come first. CLI feature development follows, with the CLI as the primary interaction surface for agents.

## Proposed implementation task map

This is the starting task list, not a frozen commitment. Keep it revisable as grammar details become concrete.

### Stage 1: Core grammar and infrastructure

1. Specify the typed models and serialized grammar for plans, Epics, phases, tasks, and upgraded specs, including arrays and multiline text.
2. Implement parsing and canonical formatting for plan and task files; upgrade spec reference parsing and formatting without a legacy reader.
3. Implement repository discovery for included workflow folders and distributed specs; scan candidate .spec files independently of workflow/spec.index, apply the discovery exclusions above, preflight parse/local-schema validity and duplicate spec IDs, and make workflow/spec.index repair sorted, POSIX-path-based, and atomic.
4. Implement stable ID lookup, cross-file reference resolution, relationship validation, direction rules, uniqueness, and cycle diagnostics.
5. Implement task graph calculations for parent/child structure, blockers, readiness, claims, priorities, tombstones, and leaf-based progress.
6. Implement safe ID/phase renames and the one-time spec-reference migration with preview and all-or-nothing writes.

### Stage 2: workflow CLI

1. Expose check, format, and index repair through the workflow command, with human output and JSON output.
2. Establish the versioned JSON CLI request/result protocol through the shared typed application service; retain the Effect argv interface as an adapter.
3. Add create and edit for plans, Epics, phases, tasks, and specs, including multiline input and atomic writes.
4. Add link operations for parentage, blockers, provenance, satisfaction, and spec traceability.
5. Add list, show, and next queries for filters, search, trees, readiness explanations, and Epic/phase progress.
6. Add tombstone cleanup and one-time JSON data import/export with its separate data envelope.
7. Package the stable `workflow` executable with Vite+ after the core and CLI routes are stable; verify the local package tarball in a scratch consumer without publishing.

### Approved follow-up: reference syntax, formatting, labels, and editor behavior

1. Extend reference parsing to accept bare same-file @<logical-id> references alongside qualified forms.
2. Validate bare references only within the current source file; resolve qualified references through their existing object notation.
3. Canonicalize same-file references to bare @<logical-id> and retain fully qualified cross-file references.
4. Set the Vite+ code formatter maximum print width to 80; keep this separate from the artifact formatter's authored-line preservation.
5. Adopt one task labels field in the one-line form labels [value1, value2]; reject repeated singular label fields.
6. Extend VS Code definition navigation to resolve bare same-file references while keeping qualified cross-file navigation.
7. Keep VS Code syntax-aware TextMate scopes and semantic declaration/reference tokens. Bold declaration IDs, section labels, Markdown bold spans, and title values; italicize Markdown emphasis; keep references regular; use the theme's default string foreground for every key/value attribute key, including `satisfies` and `derives_from`; and leave prose values at the theme's editor foreground. Give titles a bold, theme-native function-name color distinct from the reference color. Use Markdown's native code scope for inline code, do not define extension-owned foreground colors, and keep `workflowReference` unparented with TextMate reference-scope fallback.
8. Add inline-code syntax highlighting that follows the built-in VS Code Markdown extension's inline-code tokenization and scopes.
9. Add standard VS Code hovers for reference target content and enum values. Task-status help is draft=being prepared, open=not started with readiness depending on dependencies, in_progress=active, review=awaiting review, done=complete, and tombstone=deleted but retained for references/cleanup. Task-priority help documents the accepted values low, medium, high, and max in increasing urgency. Spec-status values are proposed, accepted, and superseded; their hover copy is proposed=under consideration, accepted=adopted/current, and superseded=replaced by a newer spec. The spec-status wording is UI help copy and does not change schema rules.
10. Lowercase every serialized syntax keyword and field key; migrate only repository-owned fixtures/examples from historical task priority values using P0=max, P1=high, P2=medium, and P3/P4=low, without changing phase IDs.
11. Parse shared-prefix brace groups as the ordered semantic arrays they represent and migrate approved fixture, documentation, and stress-repository examples.
12. Apply the approved disambiguating indentation, singleton root-field flattening, ID/title spacing, child-content alignment, and gofmt-style key/value alignment; test and migrate paired fixtures, documentation, and stress-repository examples.

### Approved follow-up: public workflow package and complete Spec CLI

1. Keep `workflow` as the single public executable and preserve the five command families: `check`, `write`, `query`, `repair`, and `data`. Do not publish a second `code-spec` binary.
2. Complete repository-level Spec inspection through the shared query service: list Specs, show one Spec by reference, and inspect its typed references. Report links to declarations within the selected Spec and its outgoing `derives_from` Plan/Task links. Preserve current reference rules; do not add cross-Spec object references or Task-to-Spec links. Keep human and JSON argv output plus the versioned stdin protocol consistent; reuse the checked repository view and artifact codec.
3. Keep existing `check`, `write create/edit spec`, and `repair format` behavior as the repository validation and authoring path. Do not add a second parser or make standalone `parse` a release requirement. Keep the old single-file CLI internal if tests or maintainers still need it, and remove it from user-facing quick-start instructions.
4. Make the `workflow` package publishable: select and verify the npm package name, remove the private-package restriction, add accurate package metadata and license files, and keep the Node `>=22.18.0` engine contract. Retain required runtime dependencies, including the `fs-ext` native install path.
5. Rewrite the CLI quick start and command inventory around `npm install` plus the installed `workflow` command. Document repository-root selection, Spec list/show/reference inspection, validation, authoring, and formatting with runnable examples.
6. Verify the packed artifact from a clean npm consumer on each platform the package claims to support. Check tarball contents, dependency installation including `fs-ext`, executable permissions/shebang, help/version, Spec queries, check, write, and format. Run a publish dry run; actual registry publication is a separate release action.

**Acceptance:** A clean consumer can install the tarball with npm and use one `workflow` executable for the supported Spec and workflow operations without a checkout, `nub`, or `dist/cli.js` path. Spec queries return deterministic repository-relative results and have equivalent argv, stdin JSON, and daemon-backed behavior. Package metadata, runtime files, and platform support match the verified tarball; no public-publish claim is made before the registry dry run succeeds.

## Remaining implementation-level choices

These do not change the settled product direction and can be finalized while writing the detailed grammar and CLI specifications:

- Detailed EBNF productions for shared-prefix brace groups and dated comments; they must implement the approved examples and preserve the settled relationship and cardinality rules above.
- The key allocator and comparator details for every insertion gap.
- Exact T3C data import/export envelope and flags. For the T3D CLI request/result protocol, choose the activation flag and envelope shape only after concrete request/response examples are prepared.
- Complete task and Epic lifecycle transition rules and diagnostic wording.
