## Summary

<!-- What the user can do after this change that they could not do before. -->

## Scope

- Branch: `feat/<slug>`
- Issue: #<issue>

## Checklist

### Behaviour and tests

- [ ] New behaviour is covered by automated tests in the same PR.
- [ ] Tests assert observable behaviour (tool input/output, hook effects, command output, user-visible text, defaults), not internal implementation details.
- [ ] `README.md` states every user-visible option, label, default value and requirement verbatim.

### Verification

- [ ] `bun test` passes.
- [ ] `bunx tsc --noEmit` passes.
- [ ] `bun run build` passes when runtime code or package config changes.
- [ ] If plugin loading, hooks or the single-file entrypoint changed, the built `dist/opencode-diff-reminder.js` is loaded in local OpenCode and the new behaviour works.
- [ ] If entrypoints or the published package changed, the packed tarball is verified: `npm pack`, extract it into a temporary directory, point a `plugins` entry in `opencode.json(c)` at the extracted directory, start `opencode`, and confirm the plugin loads and the new behaviour works; `bun test` only loads repo sources and does not catch files missing from the package.

### Documentation and changelog

- [ ] `README.md` is updated in English; there is no `README.ru.md` and no `docs/` tree.
- [ ] The user-visible change is under `## Unreleased` in `CHANGELOG.md`, under `### Added`, `### Changed`, `### Fixed` or `### Removed`.
- [ ] The version in `package.json` is unchanged; only a release PR moves it.

### Commits

- [ ] Feature commits include their tests in the same commit.
- [ ] A change to the project rules in `AGENTS.md` is a separate `docs:` commit.
