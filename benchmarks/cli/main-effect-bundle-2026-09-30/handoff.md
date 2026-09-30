# Fresh-main Effect bundling handoff

**Source/test/evidence slice is ready for independent code review and verification; no merge.**

Worktree `/private/tmp/spec-performance-main-next`, branch `codex/performance-main-next`; exact source parent `889d0f22f3cb2ac79a28fb59ab95c045a97b5196`. Fresh matched parent `/private/tmp/spec-performance-main-parent` is at the same commit. This slice does not descend from `9ce68f0` or `bd8bf25` and contains none of their formatter/parser/workspace source changes. Only pack configuration and one packed-package contract test change application/build behavior. Main's dirty `.gitignore` and untracked fuzz fixture remain untouched.

## Exact route result

`repair-format-write-targeted`: fresh `28c6ebe` p50/p95 2803.480/2899.875 ms; fresh main parent 308.854/331.179; candidate 259.166/281.724. Median paired cumulative 10.7679377×, parent/candidate 1.1927096×; 18/18 parent pairs faster. Fixed p50 ≤284.379, fresh paired ≥10× and no matched-parent p95 regression pass. Actual position counts 6/6/6 per variant, two warmups outside timing. Every triad preserves exact output/exit, full file bytes and independent full check; only selected Spec changes. [Report](matched/report.md), [JSON](matched/results.json), [CSV](matched/samples.csv), [profile/TDD](profile/report.md).

## Commands already run

```sh
# In fresh candidate and parent, plus preserved baseline build
nub install
nub run prepack
nub run build
# Red before pack-config edit
node --test --test-name-pattern='without external Effect' dist/test/workflow-cli-startup.test.js
# Candidate checks
node --test dist/test/workflow-cli-startup.test.js dist/test/workflow-cli-effect-builtins.test.js
node --test dist/test/workflow-cli*.test.js
# Unchanged main reproduction of the one inherited CLI failure
node --test dist/test/workflow-cli-daemon.test.js
nub exec vp lint src/test/workflow-cli-startup.test.ts vite.config.ts benchmarks/cli/workflow-main-effect-bundle-2026-09-30.mjs
nub exec vp fmt --check src/test/workflow-cli-startup.test.ts vite.config.ts benchmarks/cli/workflow-main-effect-bundle-2026-09-30.mjs
# Matched adoption run, in candidate
node benchmarks/cli/workflow-main-effect-bundle-2026-09-30.mjs --slice main-effect-bundle --route repair-format-write-targeted --cumulative --baseline /private/tmp/spec-cumulative-20260930-baseline --parent /private/tmp/spec-performance-main-parent
node benchmarks/cli/main-effect-bundle-2026-09-30/profile/capture.mjs candidate /private/tmp/spec-performance-main-next
python3 benchmarks/cli/main-effect-bundle-2026-09-30/profile/analyze.py
git diff --check
```

Native builds and 9/9 startup/built-in tests pass. The broader CLI group has one inherited fake-daemon capability fixture failure (89/90); unchanged parent reproduces it (4/5 daemon suite). No test weakening; no full-suite or package-wide green claim. The operational chunk grows to approximately 1.37 MB; other routes have correctness tests, no new timing claim. Effect subpath coverage/module identity and lightweight bootstrap loading are review targets. Library/specd still require the external Effect package; do not remove that dependency. Only Node v24.21.0/macOS arm64 measured. No Bun, composite score or automatic integration.
