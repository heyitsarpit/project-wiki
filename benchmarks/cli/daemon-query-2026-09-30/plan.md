# Daemon query reuse: predeclared measurement plan

Application parent: `889d0f22f3cb2ac79a28fb59ab95c045a97b5196`. No unmerged
Effect-bundle or formatter-stack source is included. The missing reuse path is
established in `specd-workflow-application.ts`: every query formerly called the
one-shot application service, rebuilding discovery and validation. Existing
query service projections already admit one checked handle. Hypothesis: keeping
that parsed, validated handle in a running daemon removes fresh-process parsing
and graph construction, while inventory/content reconciliation remains mandatory.
Cold module loading and CLI rendering remain, so no 10× claim is predeclared.

1. Red before green: public checked-workspace invalidating-update test fails on
   missing semantic diagnostics; RPC projection test fails on missing method;
   CLI application-service query test fails by invoking the one-shot fallback.
2. Fresh native builds at parent and candidate. Startup, CLI, workspace, RPC,
   query protocol, batch, and editor-cache focused tests must be green before
   sampling. Repair only the inherited fake daemon's advertised capabilities;
   preserve production protocol checks and record the unchanged-parent failure.
3. Reuse the existing 69-file / 25,746-line CLI fixture and list/show/next command
   definitions. Adapt the existing CLI daemon-check runner's process capture,
   ready-record handling, and exact-output comparisons. Daemon startup/indexing
   is excluded; each timed sample covers fresh CLI spawn through close, IPC,
   one serialized disk reconciliation, projection, and output.
4. For each of nine named routes (list/show/next × text/JSON/single stdin), collect
   two excluded warmups per variant plus 18 measured triads, three complete
   six-order cycles. Compare fresh parent one-shot, candidate absent-daemon
   fallback, and candidate production watching daemon. Assert actual positions
   6/6/6 per variant. Capture full stdout/stderr, exit/signal, full 69-file
   inventories and independent full-check results outside timing; normalize
   only each known temporary repository root in output.
5. Per-route gate: exact parity; daemon p95 no higher than either one-shot;
   median paired one-shot/daemon ratio ≥1.05 against both controls, each nine-pair
   half also ≥1.05, and daemon faster in ≥15/18 pairs against each control.
   Arithmetic median and nearest-rank p95; at 18 samples p95 is the maximum.
   No cross-route aggregate. Profiles after sampling are directional only.

Single stdin requests preserve one request/one snapshot and share the new path.
`query.batch` daemon reuse is explicitly deferred; existing batch behavior and
one-snapshot semantics are tested unchanged through the one-shot service.
