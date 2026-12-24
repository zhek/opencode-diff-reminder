import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DELETED_MESSAGE,
  DETECTED_HEADER,
  LARGE_MESSAGE,
  MAX_DETAILED_FILES,
  MAX_PROMPT_BYTES,
  OMITTED_SUFFIX,
  SIGNIFICANT_MESSAGE,
} from '../src/diff';
import {
  expandHome,
  extractToolPath,
  FileTracker,
  MAX_CACHE_FILES,
  MAX_FILE_BYTES,
  MODIFIED_MESSAGE,
  parseAtMentions,
  resolvePath,
} from '../src/tracker';

const cleanups: Array<() => Promise<void>> = [];

async function makeWorkspace() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opencode-diff-reminder-test-'));
  const cwd = path.join(dir, 'project');
  const home = path.join(dir, 'home');
  await fs.mkdir(cwd, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return { dir, cwd, home };
}

async function writeWithMtime(filePath: string, content: string, mtimeMs: number) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf8');
  const date = new Date(mtimeMs);
  await fs.utimes(filePath, date, date);
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

describe('path and mention parsing', () => {
  test('parseAtMentions extracts file paths and skips escaped, URL and lone mentions', () => {
    expect(parseAtMentions('что в файле @fact.txt')).toEqual(['fact.txt']);
    expect(parseAtMentions('see @fact.txt.')).toEqual(['fact.txt']);
    expect(parseAtMentions('(@a.txt) @b.txt, @c.txt')).toEqual([
      'a.txt',
      'b.txt',
      'c.txt',
    ]);
    expect(parseAtMentions('@my\\ notes.txt')).toEqual(['my notes.txt']);
    expect(parseAtMentions('@dup.txt @dup.txt')).toEqual(['dup.txt']);
    expect(parseAtMentions('\\@escaped.txt')).toEqual([]);
    expect(parseAtMentions('@https://example.com/file.txt')).toEqual([]);
    expect(parseAtMentions('lone @ and @')).toEqual([]);
    expect(parseAtMentions(undefined)).toEqual([]);
  });

  test('extracts tool paths from all supported argument shapes', () => {
    expect(extractToolPath({ filePath: 'a' })).toBe('a');
    expect(extractToolPath({ file_path: 'b' })).toBe('b');
    expect(extractToolPath({ path: 'c' })).toBe('c');
    expect(extractToolPath({ args: { filePath: 'd' } })).toBe('d');
    expect(extractToolPath({ args: { path: 'e' } })).toBe('e');
    expect(extractToolPath({})).toBeUndefined();
    expect(extractToolPath(null)).toBeUndefined();
  });

  test('expands ~ and resolves paths relative to cwd', () => {
    expect(expandHome('~', '/home/me')).toBe('/home/me');
    expect(expandHome('~/notes.txt', '/home/me')).toBe(
      path.join('/home/me', 'notes.txt'),
    );
    expect(expandHome('~\\notes.txt', '/home/me')).toBe(
      path.join('/home/me', 'notes.txt'),
    );
    expect(resolvePath('@nope', '/tmp')).toBe('/tmp/@nope');
    expect(resolvePath('../outside.txt', '/tmp/project')).toBe('/tmp/outside.txt');
    expect(resolvePath('~/my_data.txt', '/tmp/project', '/home/me')).toBe(
      path.join('/home/me', 'my_data.txt'),
    );
  });
});

describe('FileTracker', () => {
  test('caches snapshots after read/write/edit with CRLF normalization', async () => {
    const ws = await makeWorkspace();
    const tracker = new FileTracker({ cwd: ws.cwd, homeDir: ws.home });
    const file = path.join(ws.cwd, 'data.txt');
    await writeWithMtime(file, 'one\r\ntwo\r\n', 1700000000000);

    expect(await tracker.recordToolUse('s1', 'read', { path: 'data.txt' })).toBe(true);
    expect(await tracker.recordToolUse('s1', 'write', { args: { filePath: file } })).toBe(true);
    expect(await tracker.recordToolUse('s1', 'edit', { file_path: file })).toBe(true);
    expect(await tracker.recordToolUse('s1', 'shell', { path: file })).toBe(false);

    const session = tracker.sessions.get('s1');
    expect(session?.files.get(file)?.content).toBe('one\ntwo\n');
    expect(session?.files.get(file)?.mtimeMs).toBe(1700000000000);
  });

  test('blocks writes when a tracked file changed on disk, with the exact message', async () => {
    const ws = await makeWorkspace();
    const tracker = new FileTracker({ cwd: ws.cwd, homeDir: ws.home });
    const file = path.join(ws.cwd, 'data.txt');
    await writeWithMtime(file, 'one\n', 1700000000000);
    await tracker.recordToolUse('s1', 'read', { path: file });

    await expect(
      tracker.assertWriteAllowed('s1', 'write', { path: file }),
    ).resolves.toBeUndefined();

    await writeWithMtime(file, 'two\n', 1700000005000);
    await expect(
      tracker.assertWriteAllowed('s1', 'edit', { path: file }),
    ).rejects.toThrow(MODIFIED_MESSAGE);

    await tracker.recordToolUse('s1', 'read', { path: file });
    await expect(
      tracker.assertWriteAllowed('s1', 'write', { path: file }),
    ).resolves.toBeUndefined();

    await expect(
      tracker.assertWriteAllowed('s1', 'write', { path: path.join(ws.cwd, 'new.txt') }),
    ).resolves.toBeUndefined();
  });

  test('allows mtime-only changes when normalized content is unchanged', async () => {
    const ws = await makeWorkspace();
    const tracker = new FileTracker({ cwd: ws.cwd });
    const file = path.join(ws.cwd, 'same.txt');
    await writeWithMtime(file, 'same\n', 1700000000000);
    await tracker.recordToolUse('s1', 'read', { path: file });

    await writeWithMtime(file, 'same\n', 1700000005000);
    await tracker.assertWriteAllowed('s1', 'edit', { path: file });
    expect(tracker.sessions.get('s1')?.files.get(file)?.mtimeMs).toBe(
      1700000005000,
    );
  });

  test('deletes the cache entry and allows writing when a tracked file disappears', async () => {
    const ws = await makeWorkspace();
    const tracker = new FileTracker({ cwd: ws.cwd });
    const file = path.join(ws.cwd, 'gone.txt');
    await writeWithMtime(file, 'x\n', 1700000000000);
    await tracker.recordToolUse('s1', 'read', { path: file });
    await fs.unlink(file);

    await expect(
      tracker.assertWriteAllowed('s1', 'write', { path: file }),
    ).resolves.toBeUndefined();
    expect(tracker.sessions.get('s1')?.files.has(file)).toBe(false);
  });

  test('injects line-numbered diffs with exact cat -n headers', async () => {
    const ws = await makeWorkspace();
    const tracker = new FileTracker({ cwd: ws.cwd });
    const file = path.join(ws.cwd, 'notes.txt');
    const oldLines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
    await writeWithMtime(file, `${oldLines.join('\n')}\n`, 1700000000000);
    await tracker.recordToolUse('s1', 'read', { path: file });

    expect(await tracker.buildReminder('s1')).toBeUndefined();

    const newLines = [...oldLines];
    newLines[9] = 'line 10 changed';
    await writeWithMtime(file, `${newLines.join('\r\n')}\r\n`, 1700000005000);

    const reminder = await tracker.buildReminder('s1');
    expect(reminder).toBeDefined();
    expect(reminder!.startsWith('<system-reminder>\n')).toBe(true);
    expect(reminder!.endsWith('\n</system-reminder>')).toBe(true);
    expect(reminder).toContain(DETECTED_HEADER(file));
    expect(reminder).toContain('7\tline 7');
    expect(reminder).toContain('10\tline 10 changed');
    expect(reminder).toContain('13\tline 13');
    expect(reminder).not.toContain('6\tline 6');
    expect(reminder).not.toContain('14\tline 14');

    expect(await tracker.buildReminder('s1')).toBeUndefined();
  });

  test('updates mtime when content does not change and emits no reminder', async () => {
    const ws = await makeWorkspace();
    const tracker = new FileTracker({ cwd: ws.cwd });
    const file = path.join(ws.cwd, 'same.txt');
    await writeWithMtime(file, 'same\n', 1700000000000);
    await tracker.recordToolUse('s1', 'read', { path: file });

    await writeWithMtime(file, 'same\n', 1700000005000);
    expect(await tracker.buildReminder('s1')).toBeUndefined();
    expect(tracker.sessions.get('s1')?.files.get(file)?.mtimeMs).toBe(
      1700000005000,
    );
  });

  test('reports deleted files and removes them from the cache', async () => {
    const ws = await makeWorkspace();
    const tracker = new FileTracker({ cwd: ws.cwd });
    const file = path.join(ws.cwd, 'gone.txt');
    await writeWithMtime(file, 'x\n', 1700000000000);
    await tracker.recordToolUse('s1', 'read', { path: file });
    await fs.unlink(file);

    const reminder = await tracker.buildReminder('s1');
    expect(reminder).toContain(DELETED_MESSAGE(file));
    expect(tracker.sessions.get('s1')?.files.has(file)).toBe(false);
  });

  test('skips files over 1 MB and reports large changes without a diff', async () => {
    const ws = await makeWorkspace();
    const tracker = new FileTracker({ cwd: ws.cwd });
    const file = path.join(ws.cwd, 'big.txt');
    await writeWithMtime(file, 'small\n', 1700000000000);
    await tracker.recordToolUse('s1', 'read', { path: file });

    await writeWithMtime(file, 'a'.repeat(MAX_FILE_BYTES + 1), 1700000005000);
    const reminder = await tracker.buildReminder('s1');
    expect(reminder).toContain(LARGE_MESSAGE(file));
    expect(reminder).not.toContain('1\taaa');
    expect(tracker.sessions.get('s1')?.files.has(file)).toBe(false);

    await tracker.recordToolUse('s1', 'read', { path: file });
    expect(tracker.sessions.get('s1')?.files.has(file)).toBe(false);
  });

  test('per-file line and byte limits fall back to the significant-change notice', async () => {
    const ws = await makeWorkspace();
    const tracker = new FileTracker({ cwd: ws.cwd });
    const byLines = path.join(ws.cwd, 'many-lines.txt');
    await writeWithMtime(byLines, 'old\n', 1700000000000);
    await tracker.recordToolUse('s1', 'read', { path: byLines });
    const many = Array.from({ length: 205 }, (_, index) => `row ${index + 1}`).join('\n');
    await writeWithMtime(byLines, `${many}\n`, 1700000005000);

    let reminder = await tracker.buildReminder('s1');
    expect(reminder).toContain(SIGNIFICANT_MESSAGE(byLines, 205, 1));
    expect(reminder).not.toContain(DETECTED_HEADER(byLines));

    const byBytes = path.join(ws.cwd, 'many-bytes.txt');
    await writeWithMtime(byBytes, 'old\n', 1700000000000);
    await tracker.recordToolUse('s1', 'read', { path: byBytes });
    const wide = Array.from(
      { length: 100 },
      (_, index) => `${String(index + 1).padStart(3, '0')} ${'x'.repeat(100)}`,
    ).join('\n');
    await writeWithMtime(byBytes, `${wide}\n`, 1700000005000);

    reminder = await tracker.buildReminder('s1');
    expect(reminder).toContain(SIGNIFICANT_MESSAGE(byBytes, 100, 1));
  });

  test('caps detailed files at 15 and keeps the total reminder within 20 KB', async () => {
    const ws = await makeWorkspace();
    const tracker = new FileTracker({ cwd: ws.cwd });
    const files: string[] = [];
    for (let i = 0; i < 16; i += 1) {
      const file = path.join(ws.cwd, `f${String(i).padStart(2, '0')}.txt`);
      files.push(file);
      await writeWithMtime(file, 'old\n', 1700000000000);
      await tracker.recordToolUse('s1', 'read', { path: file });
    }
    for (const file of files) {
      await writeWithMtime(file, 'new\n', 1700000005000);
    }
    const reminder = (await tracker.buildReminder('s1'))!;
    const detailed = files.filter((file) => reminder.includes(DETECTED_HEADER(file)));
    const omitted = files.filter((file) =>
      reminder.includes(`${file} ${OMITTED_SUFFIX}`),
    );
    expect(detailed.length).toBe(MAX_DETAILED_FILES);
    expect(omitted.length).toBe(1);

    const budgetTracker = new FileTracker({ cwd: ws.cwd });
    const budgetFiles: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const file = path.join(ws.cwd, `budget-${i}.txt`);
      budgetFiles.push(file);
      await writeWithMtime(file, 'old\n', 1700000000000);
      await budgetTracker.recordToolUse('s2', 'read', { path: file });
    }
    const replacement = Array.from(
      { length: 100 },
      (_, index) => `${String(index + 1).padStart(3, '0')} ${'y'.repeat(40)}`,
    ).join('\n');
    for (const file of budgetFiles) {
      await writeWithMtime(file, `${replacement}\n`, 1700000005000);
    }
    const budgeted = (await budgetTracker.buildReminder('s2'))!;
    expect(Buffer.byteLength(budgeted, 'utf8')).toBeLessThanOrEqual(MAX_PROMPT_BYTES);
    expect(budgeted).toContain(OMITTED_SUFFIX);
    expect(budgetFiles.some((file) => budgeted.includes(DETECTED_HEADER(file)))).toBe(true);
  });

  test('evicts the least recently used file when the cache exceeds 100 files', async () => {
    const ws = await makeWorkspace();
    const tracker = new FileTracker({ cwd: ws.cwd });
    const files: string[] = [];
    for (let i = 0; i <= MAX_CACHE_FILES; i += 1) {
      const file = path.join(ws.cwd, `cached-${i}.txt`);
      files.push(file);
      await writeWithMtime(file, 'cached\n', 1700000000000);
      await tracker.recordToolUse('s1', 'read', { path: file });
    }
    const session = tracker.sessions.get('s1')!;
    expect(session.files.size).toBe(MAX_CACHE_FILES);
    expect(session.files.has(files[0])).toBe(false);
    expect(session.files.has(files[1])).toBe(true);
    expect(session.files.has(files[MAX_CACHE_FILES])).toBe(true);
  });

  test('tracks paths outside cwd, ~ paths and mentions without git', async () => {
    const ws = await makeWorkspace();
    const tracker = new FileTracker({ cwd: ws.cwd, homeDir: ws.home });
    const outside = path.join(ws.dir, 'outside.txt');
    await writeWithMtime(outside, 'outside\n', 1700000000000);
    await tracker.recordToolUse('s1', 'read', { path: path.join('..', 'outside.txt') });

    const homeFile = path.join(ws.home, 'my_data.txt');
    await writeWithMtime(homeFile, 'home\n', 1700000000000);
    await tracker.recordToolUse('s1', 'read', { path: '~/my_data.txt' });

    await writeWithMtime(outside, 'outside changed\n', 1700000005000);
    await writeWithMtime(homeFile, 'home changed\n', 1700000005000);
    const reminder = (await tracker.buildReminder('s1'))!;
    expect(reminder).toContain(DETECTED_HEADER(outside));
    expect(reminder).toContain(DETECTED_HEADER(homeFile));
  });

  test('@path mentions refresh snapshots and suppress reminders for the current turn', async () => {
    const ws = await makeWorkspace();
    const tracker = new FileTracker({ cwd: ws.cwd, homeDir: ws.home });
    const spaced = path.join(ws.cwd, 'my notes.txt');
    const homeFile = path.join(ws.home, 'home file.txt');
    await writeWithMtime(spaced, 'local\n', 1700000000000);
    await writeWithMtime(homeFile, 'home\n', 1700000000000);

    await tracker.recordPromptMentions(
      's1',
      'see @my\\ notes.txt, @~/home\\ file.txt. @missing.txt @https://example.com/x',
    );
    expect(tracker.sessions.get('s1')?.files.get(spaced)?.content).toBe('local\n');
    expect(tracker.sessions.get('s1')?.files.get(homeFile)?.content).toBe('home\n');
    expect(await tracker.buildReminder('s1')).toBeUndefined();

    await writeWithMtime(spaced, 'local changed\n', 1700000005000);
    await writeWithMtime(homeFile, 'home changed\n', 1700000005000);
    expect(await tracker.buildReminder('s1')).toBeUndefined();

    await tracker.recordPromptMentions('s1', 'what changed?');
    const reminder = (await tracker.buildReminder('s1'))!;
    expect(reminder).toContain(DETECTED_HEADER(spaced));
    expect(reminder).toContain(DETECTED_HEADER(homeFile));
  });

  test('@path mention refreshes a cached file instead of immediately reporting its old snapshot', async () => {
    const ws = await makeWorkspace();
    const tracker = new FileTracker({ cwd: ws.cwd });
    const file = path.join(ws.cwd, 'refresh.txt');
    await writeWithMtime(file, 'v1\n', 1700000000000);
    await tracker.recordToolUse('s1', 'read', { path: file });

    await writeWithMtime(file, 'v2\n', 1700000005000);
    await tracker.recordPromptMentions('s1', 'look at @refresh.txt');
    expect(await tracker.buildReminder('s1')).toBeUndefined();
    expect(tracker.sessions.get('s1')?.files.get(file)?.content).toBe('v2\n');
    expect(tracker.sessions.get('s1')?.files.get(file)?.mtimeMs).toBe(
      1700000005000,
    );

    await writeWithMtime(file, 'v3\n', 1700000010000);
    await tracker.recordPromptMentions('s1', 'and now?');
    const reminder = (await tracker.buildReminder('s1'))!;
    expect(reminder).toContain(DETECTED_HEADER(file));
    expect(reminder).toContain('1\tv3');
    expect(reminder).not.toContain('v1');
  });

  test('keeps sessions independent and removes state on deleteSession', async () => {
    const ws = await makeWorkspace();
    const tracker = new FileTracker({ cwd: ws.cwd });
    const file = path.join(ws.cwd, 'session.txt');
    await writeWithMtime(file, 'v1\n', 1700000000000);
    await tracker.recordToolUse('s1', 'read', { path: file });
    await tracker.recordToolUse('s2', 'read', { path: file });
    await writeWithMtime(file, 'v2\n', 1700000005000);

    expect(await tracker.buildReminder('s1')).toBeDefined();
    expect(await tracker.buildReminder('s2')).toBeDefined();
    tracker.deleteSession('s1');
    expect(tracker.sessions.has('s1')).toBe(false);
    expect(tracker.sessions.has('s2')).toBe(true);
    expect(await tracker.buildReminder('s1')).toBeUndefined();
  });
});
