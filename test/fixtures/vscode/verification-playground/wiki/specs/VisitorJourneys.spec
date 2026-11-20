spec VisitorJourneys
status        proposed
basis         inferred
location      pages and components in arpit.one revision 8fb087b
derives_from  @plan.ArpitOneJourneys.{V1,V2,V3,V4,V5}

requirements
    R1  Published writing remains directly addressable
        source  pages/writing/index.tsx and components/PostPage.tsx
        must    Exactly five article links appear at /writing.
                Reloading /writing/suspense-in-react-18 retains its title and date 2022-08-21.

    R2  Old bookmarks redirect permanently
        source  next.config.js permanent redirects
        must    /posts returns HTTP 308 with Location path /writing.
                /posts/suspense-in-react-18 redirects to /writing/suspense-in-react-18.

    R3  Artwork keyboard and share behavior
        source  components/ArtGalleryGrid.tsx
        must    ArrowRight changes the artwork ID; Escape closes and restores opener focus.
                A shared item URL reopens the same artwork.

    R4  Mobile playlist route and view state
        source  components/Nav.tsx, components/PlaylistExplorer.tsx, data/spotify-playlists.json
        must    At 390 x 844, Q4 2026 opens playlist 1KV3NddIxhOZFsMVTyGi7s.
                Long card view sets aria-pressed to true.

    R5  Unknown playlist behavior
        source  components/PlaylistExplorer.tsx missing-playlist branch
        must    An unknown playlist displays exactly Playlist not found. and zero song lists.

invariants
    I1  A supported public URL retains its intended content or explicit error behavior. [@R1, @R2, @R5]

owner ArtworkDialog
    lifetime  One open artwork dialog
    state     Selected artwork ID, dialog visibility, opener focus

    invariants
        I2  An open dialog has a selected artwork ID. [@R3]
        I3  Closing clears the item query and returns focus to the opener. [@R3]

coverage
    @R1   enforced_by [@I1]                                                         proven_by [@T1]
    @R2   enforced_by [@I1]                                                         proven_by [@T2]
    @R3   enforced_by [@I2, @I3]                                                    proven_by [@T3]
    @R4   enforced_by Mobile navigation state and PlaylistExplorer view controls    proven_by [@T4]
    @R5   enforced_by [@I1]                                                         proven_by [@T5]

tests
    T1  browser/verification.spec.mjs V1: five links, article title, date, and reload.
    T2  browser/verification.spec.mjs V2: HTTP 308 and both exact destination paths.
    T3  browser/verification.spec.mjs V3: modal focus, ArrowRight, Escape, and shared URL.
    T4  browser/verification.spec.mjs V4: 390 x 844, exact playlist/track IDs, pressed state.
    T5  browser/verification.spec.mjs V5: exact error text and zero song lists.
