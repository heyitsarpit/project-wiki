# Workflow extension verification playground

Copy this folder outside the source repository, then open the copy in VS Code with the
Workflow and Spec extension installed. This is a standalone fixture; discovery excludes it
when checking the enclosing source repository. For example, from the repository root:

```sh
cp -R test/fixtures/vscode/verification-playground /tmp/workflow-verification-playground
code /tmp/workflow-verification-playground
```

The index at `workflow/spec.index` contains paths relative to the copied project root.
These artifacts describe real arpit.one behavior at revision `8fb087b`.
Browser journeys have not been executed; task statuses remain open.

## Five checks in VS Code (about 5 minutes)

1. **Plan targets and highlighting:** open [the Plan](workflow/plans/ArpitOneJourneys.plan).
   `verification`, V1–V5, and outcomes/decisions/constraints/questions should be highlighted.
   V2 specifies HTTP 308; V4 specifies 390 × 844; V5 specifies the exact missing-playlist error.
2. **Cross-file navigation and hover:** open [the Tasks](workflow/tasks/ArpitOneJourneys/P1.task).
   Cmd-click `@plan.ArpitOneJourneys.{V1,V2,D1}` on each member: V1 and V2 must land on
   their verification declarations; D1 must land on its decision. Hover the references.
   Cmd-click the local `@T1` in T2's `blocked_by`: it must land on T1 in this file.
3. **Both invariant scopes:** open [the Spec](specs/VisitorJourneys.spec).
   Top-level I1 and ArtworkDialog's I2/I3 coexist. In coverage, Cmd-click `@I1`, `@I2`, and
   `@I3`: each must land on the corresponding declaration. Spec T1–T5 are local test IDs;
   they are distinct from Task IDs. Cmd-click the Plan V references at the top, too.
4. **Formatting and indentation:** temporarily add extra spaces between `title` and its
   text in the Plan. Run **Format Document**; spacing must become canonical. In the Spec,
   press Enter after a root invariant and after an owner invariant; indentation should stay
   at the corresponding scope. Undo these experiments to preserve the validated workspace.
5. **Missing-reference diagnostic:** in T1's `derives_from`, temporarily replace V1 with V99
   and save. Open Problems (`Cmd+Shift+M`): expect a missing Plan-target diagnostic naming
   V99. Undo and save; the diagnostic should clear. Initial files should have no workflow errors.

## CLI inspection

Run these from this folder:

```sh
workflow check
workflow format --check
workflow refs @spec.VisitorJourneys
workflow list task --ready
workflow show @task.ArpitOneJourneys.T2 --why
```

Expected: valid repository, canonical formatting, outgoing V1–V5 references, only T1 ready,
and T2 blocked by open T1. The task dependency is an editing demonstration, not a browser
execution requirement.

## Concrete browser scenarios

[Browser setup and exact assertions](browser/README.md) target the real application checkout.
Start that checkout with its existing `pnpm dev`, then run from this folder:

```sh
cd browser
npm install
npx playwright install chromium
npm test
```

All five must pass. One worker, zero retries, 30-second test timeout, 5-second assertion wait.
Output: `browser/artifacts/results.json` plus traces/screenshots in `browser/artifacts/browser`.
These limits are runner settings, not product performance claims. Missing gallery items or
playlist data must be investigated, not mocked away. Run only V2 with:

```sh
npm test -- --grep '^V2 '
```

If an existing VS Code window retains old extension code, run **Developer: Reload Window**.
