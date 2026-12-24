# AGENTS.md

`opencode-diff-reminder` — an OpenCode V2 plugin (TypeScript, Bun for tests and build, npm for distribution).

The repository contains the server plugin in `src/`, Bun tests in `test/`, and the npm package manifest in `package.json`. The package has one server part (`.`) using `@opencode/plugin`; do not add TUI, GUI, or RPC parts without an explicit decision. `src/index.ts` default-exports `Plugin.define({ id, setup })` with the fixed ID `opencode-diff-reminder`. Use `package.json` for the exact scripts and dependency ranges.

Identity is fixed: package and repository name `opencode-diff-reminder`. Do not rename it to variants such as `opencode-code-diff-reminder`. The plugin ID is declared in the server part's `Plugin.define({ id, setup })`; choose it once and keep it stable.

## Non-negotiable rules

- **All code must be covered by automated tests.** New functionality and bug fixes always get one — a bug-fix test must reproduce the original defect (fails before the fix, passes after). An implementation task without tests is not done.
- **Definition of done.** `bun test` and `bunx tsc --noEmit` pass, `bun run build` passes when runtime code or package config changes, new behaviour has a test, and a user-visible change updates `README.md` and `CHANGELOG.md` in the same commit. Documentation is part of the task, not a follow-up. A change with nothing for the user to notice — `chore`, `docs`, `refactor`, test work — does not touch `CHANGELOG.md`.
- **Everything is English.** Code, identifiers, file names, `README.md`, `CHANGELOG.md`. There is no `README.ru.md` and no `docs/` tree; `README.md` is the only user-facing document.
- **README links are absolute.** `README.md` may be published on npm and rendered outside this tree, so every Markdown link and image in it MUST be a full `https://…` URL, including the license. A relative `LICENSE` link is broken there.
- **Changelog first, versions later.** An ordinary PR never touches the version. A user-visible change is added to `CHANGELOG.md` under `## Unreleased` at the top of the file, under the same subheadings a released entry uses: `### Added`, `### Changed`, `### Fixed`, `### Removed`. Such a PR creates no `## [X.Y.Z]` heading, adds no release link, and leaves every version field alone. The `## Unreleased` section is created by the first PR with something to put in it.
- **Only a PR from `chore/release-<version>` moves a version**, and it moves every trace of it in one commit: `## Unreleased` becomes `## [X.Y.Z] — date` with that day's date, `[X.Y.Z]: https://github.com/zhek/opencode-diff-reminder/releases/tag/vX.Y.Z` is appended, and the version in `package.json` (and any lockfile field that records the root package version) becomes `X.Y.Z`. A feature raises the minor, a fix the patch. The commit is `chore: release <version>`. There is no `release` commit type in this project: squash-merge turns the PR title into the commit on `main`, so a type from the convention beats a prettier word. Anything a release PR leaves behind in `Unreleased` silently ships with the next release, which is the cost of a partial release PR.
- **Write `CHANGELOG.md` and `README.md` from the user's side.** What changed in behaviour, what became configurable, what stopped working. Implementation detail — function and module names, how hooks dispatch, internal protocol fields — does not belong in a document a user reads; put it in code comments or the PR description. The test: if a line cannot be checked without opening the source, it is not a description for the user.
- **README pins every user-visible value.** A change that introduces or alters an option, user-visible text (message, reminder, error text), a default value or a constant must state it verbatim in `README.md`: the exact option name, its default value (say so when there is none), the text itself rather than a summary, and the constant's exact value and unit. "A configurable message" or "an error message" is not enough — a reader must be able to check the value without opening the source.
- **Keep plugin logs clean.** OpenCode captures plugin output in its server logs. Never log secrets, prompts, or full file contents, and remove temporary diagnostics before merge.

## Commands

These commands use Bun, not Node; follow `package.json` if scripts differ.

```bash
bun install                   # dependencies
bun test                      # full suite
bun test test/<name>.test.ts  # single file
bunx tsc --noEmit             # typecheck
bun run build                 # single-file build in dist/
```

The runner is **Bun**, not Node. Do not "fix" a failing test by switching runners.

Local OpenCode testing:

- Add the checkout directory to `plugins` in `opencode.json(c)`, or place the plugin package under `.opencode/plugins/` for automatic discovery. Relative paths resolve from the config file containing the entry, and a configured local path must be a directory.
- Passing an object entry (`{ "package": "./path", "options": { … } }`) supplies `ctx.options` during `setup`.
- `opencode plugin list` shows globally installed package plugins; `opencode plugin add <package>` installs a published package. Local paths are configured directly and `plugin add` does not accept tarballs or directories.
- The single-file build is `dist/opencode-diff-reminder.js`; copy it as a physical file (not a symlink) into `~/.config/opencode/plugins/` or `.opencode/plugins/` to load it globally or per project.
- Config changes reload plugins without a restart. Changes to unwatched local dependencies may still need `opencode service restart`; `/reload` forces a full reload.
- After rebuilding, confirm the local install is active via `opencode plugin list` or `GET /api/plugin`; `dist/` is generated output and is never committed.

Before a release, verify the packed tarball, not only the sources: `npm pack`, extract it into a temporary directory, point a `plugins` entry in `opencode.json(c)` at the extracted directory, start `opencode`, and confirm the plugin loads and its entrypoint works. `bun test` loads sources from the repo and does not catch runtime files omitted from the npm package by `files` or `.npmignore`.

## Plugin structure that matters

- **This package exports one server part.** One package has a single `package.json` and exports parts: server (`.` or `./server`), TUI (`./tui`), GUI (`./gui-experimental` pointing at `plugin.toml`), and RPC (`./rpc`). This plugin exports `.` from `src/index.ts` and has no TUI, GUI, or RPC parts; do not add other parts without an explicit decision.
- **The server part uses `@opencode/plugin`.** It default-exports `Plugin.define({ id, setup(ctx) })`; `setup` may return a cleanup function. Use the `ctx` APIs for transforms, runtime hooks (`ctx.<domain>.hook(...)`), tools, commands, sessions, storage, events, and options. Follow the V2 server guide; do not assume an API exists without checking it.
- **The published package must include every runtime file.** Declare `"type": "module"`, `exports`, `files`, and a compatible `@opencode/plugin` dependency in `package.json`. npm's `files` field and `.npmignore` can silently drop entrypoints or referenced files.
- **Local directories load like packages.** With a `package.json` `name` and `exports`, OpenCode loads the exported parts; without them it falls back to root `server`, `index`, `tui`, `rpc` files and `plugin.toml` for the GUI part. Do not create two root entrypoints by accident or assume one part's capabilities exist in another.
- **OpenCode V2 is not Claude Code, Qwen Code, Codex, Gemini CLI, Antigravity, or OpenCode V1.** Do not copy their plugin layouts, hook JSON contracts, or SDK packages. V1 plugin APIs and hooks are different from V2; consult the V2 docs before porting anything.

## Git conventions

Commit messages are **English**, Conventional Commits.

Types: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `chore`. Dependency bumps, build/config changes, and formatting land under `chore`.

```text
<type>: <description>
```

- **No scope.** The description is enough; a scope repeats the area and filters nothing.
- Keep the body short. The code says *what*; the commit says *why*. Long bodies go stale faster than short ones.

Rules:

- **`main` is always green** — all tests pass and `bunx tsc --noEmit` is clean.
- **One branch per unit of work**, branched from `main`: `feat/<slug>`, `fix/<slug>`, `chore/<slug>`.
- **`feat:` and `fix:` carry their tests in the same commit** — the test ships with the code, not in a follow-up.
- **Rule changes are `docs:` commits.** Editing `AGENTS.md` goes in a `docs:` commit, separate from implementation commits.
- **Documentation follows the change.** When a change is user-visible, `README.md` and `CHANGELOG.md` are updated in the same commit as the behaviour they describe; a docs-only edit may touch either alone.
- **Squash-merge** the PR into `main`; the PR title becomes the commit message.

## Docs

- Official OpenCode V2 docs: `https://opencode.ai/v2/docs/` (machine-readable index: `https://opencode.ai/v2/llms.txt`).
- Relevant plugin pages: `/v2/docs/build/plugins`, `/v2/docs/build/plugins/server`, `/v2/docs/build/plugins/cli`, `/v2/docs/build/plugins/gui`, `/v2/docs/build/plugins/rpc`, `/v2/docs/build/plugins/migrate-v1`, `/v2/docs/plugins`, and `/v2/docs/cli/plugins`.
- When filling out `README.md`, start with `# OpenCode Diff Reminder` exactly — title case, no brand and no emoji — followed by one sentence: what the plugin adds and where. It is the only user-facing document.
- `README.md` is published on npm, so every link and image is a full `https://…` URL, including the license.
