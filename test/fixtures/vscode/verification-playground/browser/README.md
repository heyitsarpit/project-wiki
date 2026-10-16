# Concrete verification example: arpit.one

This example targets the real [arpit.one application](https://github.com/heyitsarpit/arpit.one),
revision `8fb087b`. It contains a [Plan](../workflow/plans/ArpitOneJourneys.plan) and five executable
[Playwright scenarios](verification.spec.mjs). The counts, URLs, text, and selectors come from that
revision, rather than hypothetical app behavior.

The website has no existing browser-test command. This example supplies a separate harness;
it does not change application dependencies or require a new project verification directory.

## Run the example

1. Start that application revision with its existing `pnpm dev` command on port 3000.
2. From this example directory, copy the harness outside the skill install:

   ```sh
   cp -R . /tmp/arpit-one-verify
   cd /tmp/arpit-one-verify
   ```

3. Run `npm install` in the copied directory.
4. Run `npx playwright install chromium`.
5. Run `npm test`. Use `BASE_URL=http://127.0.0.1:3001 npm test` for a different server port.

Run one verification target with `npm test -- --grep '^V3 '`. Reference that target in a supported
Plan-reference field as `@plan.ArpitOneJourneys.V3`.

## Exact pass conditions

| Target | Required observations |
|---|---|
| V1 | Five published article links; one Writing H1; article date `2022-08-21` survives reload. |
| V2 | Both legacy requests return HTTP 308 with the exact corresponding `/writing` paths. |
| V3 | Nonempty artwork ID changes on ArrowRight; Escape closes, clears the ID, restores focus. |
| V4 | At 390 × 844, the Q4 2026 route, exact track URL, pressed control, and return link work. |
| V5 | Unknown playlist: exactly `Playlist not found.`; zero song lists. |

The complete assertions include article text, artwork deep-link reopening, playlist ID
`1KV3NddIxhOZFsMVTyGi7s`, and track URL ending `709TS0mvoyISKvljXUBcnD`.
V3 needs at least two gallery items; V4/V5 need the checked-in nonempty playlist snapshot.
These prerequisites are not replaced with mocks or skipped to obtain a pass.

The runner uses one worker, zero retries, a 30-second test timeout, and a 5-second assertion wait.
Those are execution limits, not claims about product latency. Success means all five tests pass.
Traces and screenshots go to `artifacts/browser`; results go to `artifacts/results.json`.
The JSON records failed assertions and their actual values. A missing prerequisite is a failure or
blocker to investigate, not verified behavior.

## Source anchors

All paths below are relative to the application checkout:

- V1: `pages/writing/index.tsx`, `pages/writing/[slug].tsx`, `components/PostPage.tsx`,
  `utils/loadMDX.ts`, and `posts/suspense-in-react-18.mdx`.
- V2: `next.config.js` declares the two permanent redirects.
- V3: `components/ArtGalleryGrid.tsx` owns query state, keys, modal controls, and focus restoration.
- V4: `components/Nav.tsx`, `components/PlaylistExplorer.tsx`, and `data/spotify-playlists.json`.
- V5: `components/PlaylistExplorer.tsx` contains the exact missing-playlist error branch.

Syntax and Playwright test discovery have been checked. The five browser journeys have not been run.
Keep actual execution results in Task evidence; update the Plan targets when the app or recipe changes.
