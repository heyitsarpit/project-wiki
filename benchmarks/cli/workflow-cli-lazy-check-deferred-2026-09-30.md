# Lazy check command loading: deferred assessment

Audit base: `cb42827d34e23d90fb5968331792ee8c0cdf3284` (`cb42827`). No candidate or source change was made. This slice is **deferred and not accepted**.

## Evidence

The parent reference for `check-root-flag` is p50 **266.052 ms** and p95 **278.150 ms**. The required 25% p50 reduction sets a target of **199.539 ms or less**, with p95 no worse than the parent. These values come from the prior cumulative run, which compared `28c6ebe` with integrated revision `cb82f73`; no new `cb42827` samples were collected, so the adoption gate was not evaluated.

The profile artifact labeled `workflow-formatter-hotpath-2026-09-29-after-ddbabb3` embeds source revision `8d08284bed243b0f0cffa0066c0f483951017601`, an ancestor of `ddbabb3`. It recorded **48.499 ms** sampled in `compileSourceTextModule` within a **313.69 ms** full-process check. The `after-ddbabb3` text is the artifact label, not its embedded source revision. This is directional historical evidence only, not a matched measurement for `cb42827` or a candidate, and does not support the adoption target.

The check route depends on the shared `WorkflowResultSchema` and result validator, which cover all workflow operations; the CLI also statically loads every command family. Safely splitting this route would require shared schema and parser changes, beyond this bounded slice.

No tests or build were run because no candidate was made. These links are prior evidence, not new samples:

- [Cumulative benchmark report](./cumulative-2026-09-30/workflow-cli-cumulative-2026-09-30-summary.md)
- [Cumulative raw JSON](./cumulative-2026-09-30/workflow-cli-cumulative-2026-09-30.json)
- [Cumulative raw CSV](./cumulative-2026-09-30/workflow-cli-cumulative-2026-09-30.csv)
- [Prior profile details](./workflow-formatter-hotpath-2026-09-29-after-ddbabb3-profiles.json)
- [Prior full-process check CPU profile](./workflow-formatter-hotpath-2026-09-29-after-ddbabb3-repository-check-full-process.cpuprofile)
