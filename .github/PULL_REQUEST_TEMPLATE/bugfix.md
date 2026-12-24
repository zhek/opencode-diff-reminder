## Summary

<!-- What went wrong and what should happen instead. -->

Fixes #<issue>

Branch: `fix/<slug>`

## Reproduction

<!-- Steps, input or environment that shows the defect. -->

## Checklist

- [ ] A regression test reproduces the defect: it fails before the fix and passes after.
- [ ] The test and the fix are in the same commit.
- [ ] `bun test` passes.
- [ ] `bunx tsc --noEmit` passes.
- [ ] `bun run build` passes when runtime code or package config changes.
- [ ] If the fix affects plugin loading or hooks, the built `dist/opencode-diff-reminder.js` is loaded in local OpenCode and the fix works.
- [ ] If the fix is user-visible, it is under `### Fixed` in `## Unreleased` of `CHANGELOG.md`.
- [ ] The version in `package.json` is unchanged; only a release PR moves it.
- [ ] `README.md` is updated in English; there is no `README.ru.md` and no `docs/` tree.
- [ ] If entrypoints or the published package changed, the packed tarball is verified: `npm pack`, extract it into a temporary directory, point a `plugins` entry in `opencode.json(c)` at the extracted directory, start `opencode`, and confirm the plugin loads and the fix works; `bun test` only loads repo sources and does not catch files missing from the package.
