# Changelog

## [1.0.0] — 2026-12-24

### Added

- OpenCode V2 plugin that watches files read, written or edited by the agent
  and adds line-numbered change reminders to the next model request, including
  files outside the project directory and paths referenced with `@path`
  mentions.
- Overwrite protection for `write` and `edit` when a tracked file changed on
  disk since it was last read, with the exact blocking message
  `File has been modified since read, either by the user or by a linter. Read it again before attempting to write it.`
- In-memory per-session tracking with cleanup on `session.deleted`, a
  `100`-file LRU cache, a `1 MB` file limit, `200`-line / `8 KB` per-file diff
  limits, and a `15`-file / `20 KB` per-request context budget.
- Single-file build (`bun run build`) for installing the plugin as a physical
  file in OpenCode's global or project plugins directory.

### Fixed

- File-change reminders are also added as the last user-role message of the
  request, so the updated file content takes precedence over older `read`
  results in conversation history.

[1.0.0]: https://github.com/zhek/opencode-diff-reminder/releases/tag/v1.0.0
