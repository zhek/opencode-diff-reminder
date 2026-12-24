# OpenCode Diff Reminder

[![npm version](https://img.shields.io/npm/v/opencode-diff-reminder)](https://www.npmjs.com/package/opencode-diff-reminder)
[![License: MIT](https://img.shields.io/npm/l/opencode-diff-reminder)](https://github.com/zhek/opencode-diff-reminder/blob/main/LICENSE)
[![OpenCode V2](https://img.shields.io/badge/OpenCode-V2-5b8def)](https://opencode.ai/v2/docs/)

**Related diff-reminder plugins:** [Antigravity](https://github.com/zhek/antigravity-diff-reminder) · [Codex](https://github.com/zhek/codex-diff-reminder) · [Qwen](https://github.com/zhek/qwen-diff-reminder)

**Claude Code-style file change reminders for OpenCode:** detects manual edits (including external paths) and injects line-numbered diffs into context, so you never have to tell the agent to re-read modified files.

## Why use it

- **No manual re-read prompts:** Edit files in your editor between prompts — the agent automatically receives the updated lines on your next message.
- **Overwrite protection:** Blocks `write` and `edit` if a file changed on disk since the agent last read it.
- **Works anywhere:** Tracks files inside and outside the project directory (including `~` paths) without requiring `.git`.
- **Context-friendly:** Injects only compact `cat -n` line snippets within strict size budgets.

## Example

```text
  Without this plugin                            With OpenCode Diff Reminder
 ──────────────────────                         ────────────────────────────
  1. You: "Check @data.json"                     1. You: "Check @data.json"
  2. You edit data.json & save                   2. You edit data.json & save
  3. You: "What's the status?"                   3. You: "What's the status?"
  4. OpenCode: ❌ Answers from old file            ↳ Plugin attaches only changed lines
     (until you say "re-read data.json")          4. OpenCode: ✅ Answers using updated data
```

On step 3, the plugin silently attaches this reminder to the model context:

```xml
<system-reminder>
Note: /path/to/data.json changed on disk since you last read it. That's usually deliberate, so take it as the current state rather than reverting it; if the change looks wrong, say so rather than undoing it yourself — otherwise no need to call it out. Here are the relevant changes (shown with line numbers):
12	  "status": "approved"
</system-reminder>
```

## What it does

The plugin runs in-process inside the OpenCode server and uses the OpenCode V2 plugin API:

- `tool.execute.before` for `write` and `edit` — blocks the write when a tracked file was modified since the agent last read it. The exact message is:
  `File has been modified since read, either by the user or by a linter. Read it again before attempting to write it.`
- `tool.execute.after` for `read`, `write` and `edit` — stores an in-memory snapshot of the file (CRLF converted to LF) in the session cache.
- Prompt hook — parses `@path` mentions in the user prompt (`@data.txt`, `@../notes.txt`, `@~/my_data.txt`) and refreshes their snapshots. Spaces and punctuation in a path can be escaped with `\`, for example `@my\ notes.txt`. URLs and a lone `@` are ignored. Mentioned files are not reported again in the same user turn because OpenCode already includes their current content.
- Context hook — compares tracked files with their snapshots and adds a single `<system-reminder>` block to the request context, including immediately before the model call, so the changed file content takes precedence over an older `read` result in conversation history. Mentioned files are skipped for that turn.
- `session.deleted` event — removes the in-memory cache for that session.

Files inside and outside the project directory are supported, including `~` paths, and the plugin works without `.git`.

## Install

### From npm

After the package is published, install it into your OpenCode configuration:

```bash
opencode plugin add opencode-diff-reminder
```

Or add it to `opencode.json(c)`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-diff-reminder"]
}
```

### From a local checkout

Add the checkout directory to `plugins` in `opencode.json(c)`. Relative paths resolve from the config file containing the entry, and the configured local path must be a directory:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["./opencode-diff-reminder"]
}
```

Alternatively, place the plugin package directory under `.opencode/plugins/` (project-local) or `~/.config/opencode/plugins/` (global) for automatic discovery.

### Single-file build

Build a single autonomous `.js` file and copy it as a physical file (do not use a symlink) into `~/.config/opencode/plugins/` or `.opencode/plugins/`:

```bash
bun install
bun run build
cp dist/opencode-diff-reminder.js ~/.config/opencode/plugins/opencode-diff-reminder.js
```

For a project-local install, copy it to `.opencode/plugins/opencode-diff-reminder.js`.

Config changes reload plugins without restarting OpenCode. If local dependency changes are not picked up, run `opencode service restart`, or use `/reload` for a full reload.

## Options

The plugin accepts no options and has no configurable defaults. All limits and messages below are fixed.

## Behaviour and limits

- Session state lives only in memory, keyed by session ID. It is removed when the session is deleted (`session.deleted`) and when the plugin unloads.
- Up to `100` files are tracked per session; the least recently used entry is evicted first.
- Files larger than `1 MB` (`1048576` bytes) are not cached. If a tracked file grows past that size before a prompt, its cache entry is removed and the reminder reports:
  `Note: <path> changed on disk and is larger than 1 MB. Read it again via read before relying on its contents.`
- A tracked file deleted before a prompt removes its cache entry and adds:
  `Note: <path> was deleted on disk since you last read it.`
- Changed-line fragments include `3` lines of context and use `cat -n` style (`<line-number>\t<line-text>`).
- A single-file diff is limited to `200` lines and `8 KB` (`8192` bytes). Exceeding either limit replaces the diff with:
  `Note: <path> changed on disk significantly (+N/-M lines). Read it again via read before relying on its contents.`
- One prompt carries at most `15` files with detailed diffs and `20 KB` (`20480` bytes) of reminder content. Remaining changed files are listed as:
  `<path> (changed on disk, diff omitted due to context budget)`
- The detailed reminder header is:
  `Note: <path> changed on disk since you last read it. That's usually deliberate, so take it as the current state rather than reverting it; if the change looks wrong, say so rather than undoing it yourself — otherwise no need to call it out. Here are the relevant changes (shown with line numbers):`

## Development

Requirements: OpenCode V2 and Bun (for tests and the single-file build).

```bash
bun install          # install dependencies
bun test             # run the full test suite
bunx tsc --noEmit    # typecheck
bun run build        # build dist/opencode-diff-reminder.js
```

## License

[MIT](https://github.com/zhek/opencode-diff-reminder/blob/main/LICENSE)
