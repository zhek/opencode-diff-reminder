## Summary

<!-- Why this maintenance work matters. State it if any user-visible behaviour changes. -->

## Checklist

- [ ] This does not add new functionality; a feature uses the feature template.
- [ ] `bun test` passes.
- [ ] `bunx tsc --noEmit` passes.
- [ ] `bun run build` passes when runtime code or package config changes.
- [ ] A code change comes with automated tests; a refactor keeps the existing tests green and does not change behaviour.
- [ ] If the change is user-visible (for example `perf`), it is under `## Unreleased` in `CHANGELOG.md`; `chore`, `docs`, `refactor` and test work leave `CHANGELOG.md` untouched.
- [ ] The version in `package.json` is untouched; only a release PR moves it.
- [ ] Documentation changes update `README.md` in English; there is no `README.ru.md` and no `docs/` tree.
- [ ] Changes to the project rules in `AGENTS.md` are a separate `docs:` commit.
- [ ] If entrypoints or the published package changed, the packed tarball is verified: `npm pack`, extract it into a temporary directory, point a `plugins` entry in `opencode.json(c)` at the extracted directory, start `opencode`, and confirm the plugin loads; `bun test` only loads repo sources and does not catch files missing from the package.
