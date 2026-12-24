## Release

- Version: `X.Y.Z`
- Branch: `chore/release-<version>`
- Release date: `YYYY-MM-DD`

A feature raises the minor version; a fix raises the patch version.

## Checklist

- [ ] `## Unreleased` is renamed to `## [X.Y.Z] — YYYY-MM-DD` with today's date.
- [ ] `[X.Y.Z]: https://github.com/zhek/opencode-diff-reminder/releases/tag/vX.Y.Z` is appended to `CHANGELOG.md`.
- [ ] The version in `package.json` is `X.Y.Z`.
- [ ] Everything that was under `## Unreleased` is carried into the release; nothing is left behind to ship silently with the next release.
- [ ] The version bump matches the accumulated entries: a feature raises the minor, a fix raises the patch.
- [ ] The PR carries only the release changes.
- [ ] The commit is `chore: release X.Y.Z`.
- [ ] `bun test` passes.
- [ ] `bunx tsc --noEmit` passes.
- [ ] `bun run build` produces `dist/opencode-diff-reminder.js`, and that single-file build loads in local OpenCode.
- [ ] The packed tarball is verified: `npm pack`, extract it into a temporary directory, point a `plugins` entry in `opencode.json(c)` at the extracted directory, start `opencode`, and confirm the plugin loads and its entrypoint works; `bun test` only loads repo sources and does not catch files missing from the package.
- [ ] `main` is green: all tests pass.
