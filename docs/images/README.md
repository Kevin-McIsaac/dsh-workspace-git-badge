# README images

These are **real screenshots** of the DSH Web GUI in dark mode, cropped to the
surface each one shows. No desktop chrome, conversation content, credentials or
filesystem paths appear in the images.

## How they were captured

1. Boot an isolated DSH profile with the plugin from this working tree on
   DSH 0.4.0-rc.1 and open the Web GUI in dark mode at 2x pixel density.
2. Create four temporary local git repositories with the documented states:
   a linked worktree, a merge-ready pull request, failing CI, and an in-sync
   branch.
3. Use fixture sessions for the four rows and a deterministic `gh` CLI fixture
   for the PR and CI metadata. The screenshots show real plugin rendering, not
   a drawing of it.
4. Crop to the input chip and to the sidebar session rows. The relative times
   in the sidebar are live UI output and change when the screenshots are retaken.
   The PNGs are 2x captures. The README sets explicit `width` values to show them
   at natural UI size: 340px for the chip and 288px for the sidebar.

| File | Shows |
|---|---|
| `chip.png` | the input chip for a linked-worktree session: a blue push arrow, the worktree tree mark, branch `feat/worktree-aware-chip`, `↑2 ↓0 main`, `✎3`, and a passing `PR#18` token |
| `session-rows.png` | sidebar session rows: a green in-sync disc, a red cross for failing CI, a green merge glyph for a merge-ready pull request, and a blue push arrow |

## Updating them

1. Keep the filename, width, and alt text in the README; replace the PNG in place.
   Nothing else needs editing unless the shown state changes.
2. Capture the dark theme, which is what the READMEs reference. A light variant
   is a `*-light.png` sibling plus a `<picture>` element in the README.
3. Show the state, not an empty shell: dirty files with counts, a worktree mark,
   and mixed PR states read better than an all-green row.
4. Crop to the surface itself: the chip, the card, or the sidebar rows. Do not
   include private paths, account data, or conversation content.

The screenshots are illustrations. The test suite and `docs/VERIFICATION.md`
are the evidence for behavior.
