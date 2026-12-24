import { describe, expect, test } from 'bun:test';
import {
  buildReminder,
  CONTEXT_LINES,
  countChanges,
  DELETED_MESSAGE,
  DETECTED_HEADER,
  diffLines,
  formatDiff,
  LARGE_MESSAGE,
  MAX_DETAILED_FILES,
  MAX_DIFF_BYTES_PER_FILE,
  MAX_DIFF_LINES_PER_FILE,
  MAX_PROMPT_BYTES,
  normalizeText,
  OMITTED_SUFFIX,
  SIGNIFICANT_MESSAGE,
  splitLines,
} from '../src/diff';

describe('diff helpers', () => {
  test('exposes the documented limits', () => {
    expect(CONTEXT_LINES).toBe(3);
    expect(MAX_DIFF_LINES_PER_FILE).toBe(200);
    expect(MAX_DIFF_BYTES_PER_FILE).toBe(8192);
    expect(MAX_PROMPT_BYTES).toBe(20480);
    expect(MAX_DETAILED_FILES).toBe(15);
  });

  test('normalizes CRLF and splits lines like a text file', () => {
    expect(normalizeText('one\r\ntwo\r\n')).toBe('one\ntwo\n');
    expect(splitLines('')).toEqual([]);
    expect(splitLines('one\ntwo\n')).toEqual(['one', 'two']);
    expect(splitLines('one\ntwo')).toEqual(['one', 'two']);
  });

  test('formats changed lines with 3 context lines and cat -n numbers', () => {
    const oldLines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
    const newLines = [...oldLines];
    newLines[9] = 'line 10 changed';
    const ops = diffLines(oldLines, newLines);
    expect(countChanges(ops)).toEqual({ added: 1, removed: 1 });
    const fragment = formatDiff(ops);
    expect(fragment).toContain('7\tline 7');
    expect(fragment).toContain('10\tline 10 changed');
    expect(fragment).toContain('13\tline 13');
    expect(fragment).not.toContain('6\tline 6');
    expect(fragment).not.toContain('14\tline 14');
  });

  test('formats inserted lines and countChanges counts both sides', () => {
    const ops = diffLines(['a', 'b'], ['a', 'x', 'b', 'y']);
    expect(countChanges(ops)).toEqual({ added: 2, removed: 0 });
    const fragment = formatDiff(ops);
    expect(fragment).toContain('2\tx');
    expect(fragment).toContain('4\ty');
  });

  test('handles pure insertion, pure deletion and asymmetric leftovers', () => {
    expect(diffLines([], ['new'])).toEqual([{ type: 'insert', line: 'new' }]);
    expect(diffLines(['old'], [])).toEqual([{ type: 'delete', line: 'old' }]);
    expect(countChanges(diffLines(['a', 'b', 'c'], ['b']))).toEqual({
      added: 0,
      removed: 2,
    });
  });

  test('falls back to replace-all for very large diff tables', () => {
    const oldLines = Array.from({ length: 2001 }, (_, index) => `old ${index}`);
    const newLines = Array.from({ length: 2001 }, (_, index) => `new ${index}`);
    const ops = diffLines(oldLines, newLines);
    expect(countChanges(ops)).toEqual({ added: 2001, removed: 2001 });
    expect(ops.slice(0, 2001).every((op) => op.type === 'delete')).toBe(true);
    expect(ops.slice(2001).every((op) => op.type === 'insert')).toBe(true);
  });

  test('buildReminder uses exact wrappers, messages and omitted suffix', () => {
    const block = buildReminder([
      {
        kind: 'detailed',
        path: '/tmp/a.txt',
        fragment: '1\tone',
      },
      { kind: 'text', text: DELETED_MESSAGE('/tmp/gone.txt') },
      { kind: 'text', text: LARGE_MESSAGE('/tmp/big.txt') },
      {
        kind: 'text',
        text: SIGNIFICANT_MESSAGE('/tmp/significant.txt', 205, 1),
      },
    ]);
    expect(block.startsWith('<system-reminder>\n')).toBe(true);
    expect(block.endsWith('\n</system-reminder>')).toBe(true);
    expect(block).toContain(`${DETECTED_HEADER('/tmp/a.txt')}\n1\tone`);
    expect(block).toContain(`Note: /tmp/gone.txt was deleted on disk since you last read it.`);
    expect(block).toContain(
      `Note: /tmp/big.txt changed on disk and is larger than 1 MB. Read it again via read before relying on its contents.`,
    );
    expect(block).toContain(
      `Note: /tmp/significant.txt changed on disk significantly (+205/-1 lines). Read it again via read before relying on its contents.`,
    );
  });

  test('buildReminder caps detailed files and total prompt bytes', () => {
    const many = Array.from({ length: 16 }, (_, index) => ({
      kind: 'detailed' as const,
      path: `/tmp/file-${index}.txt`,
      fragment: '1\tchanged',
    }));
    const block = buildReminder(many);
    expect(
      many.filter((entry) => block.includes(DETECTED_HEADER(entry.path))).length,
    ).toBe(15);
    expect(block).toContain(`/tmp/file-15.txt ${OMITTED_SUFFIX}`);

    const large = Array.from({ length: 6 }, (_, index) => ({
      kind: 'detailed' as const,
      path: `/tmp/large-${index}.txt`,
      fragment: Array.from(
        { length: 100 },
        (_, line) => `${line + 1}\t${'y'.repeat(100)}`,
      ).join('\n'),
    }));
    const budgeted = buildReminder(large);
    expect(Buffer.byteLength(budgeted, 'utf8')).toBeLessThanOrEqual(
      MAX_PROMPT_BYTES,
    );
    expect(budgeted).toContain(OMITTED_SUFFIX);
    expect(budgeted).toContain(DETECTED_HEADER('/tmp/large-0.txt'));
  });
});
