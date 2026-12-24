export const CONTEXT_LINES = 3;
export const MAX_DIFF_LINES_PER_FILE = 200;
export const MAX_DIFF_BYTES_PER_FILE = 8192;
export const MAX_PROMPT_BYTES = 20480;
export const MAX_DETAILED_FILES = 15;

export type DiffOpType = 'equal' | 'delete' | 'insert';

export interface DiffOp {
  type: DiffOpType;
  line: string;
}

export interface ChangeCounts {
  added: number;
  removed: number;
}

export type ReminderEntry =
  | { kind: 'detailed'; path: string; fragment: string }
  | { kind: 'text'; text: string };

export const DETECTED_HEADER = (filePath: string): string =>
  `Note: ${filePath} changed on disk since you last read it. That's usually deliberate, so take it as the current state rather than reverting it; if the change looks wrong, say so rather than undoing it yourself — otherwise no need to call it out. Here are the relevant changes (shown with line numbers):`;

export const SIGNIFICANT_MESSAGE = (
  filePath: string,
  added: number,
  removed: number,
): string =>
  `Note: ${filePath} changed on disk significantly (+${added}/-${removed} lines). Read it again via read before relying on its contents.`;

export const LARGE_MESSAGE = (filePath: string): string =>
  `Note: ${filePath} changed on disk and is larger than 1 MB. Read it again via read before relying on its contents.`;

export const DELETED_MESSAGE = (filePath: string): string =>
  `Note: ${filePath} was deleted on disk since you last read it.`;

export const OMITTED_SUFFIX =
  '(changed on disk, diff omitted due to context budget)';

export function normalizeText(text: string): string {
  return String(text).replace(/\r\n/g, '\n');
}

export function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

export function diffLines(oldLines: string[], newLines: string[]): DiffOp[] {
  let prefixLength = 0;
  while (
    prefixLength < oldLines.length &&
    prefixLength < newLines.length &&
    oldLines[prefixLength] === newLines[prefixLength]
  ) {
    prefixLength += 1;
  }

  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (
    oldEnd > prefixLength &&
    newEnd > prefixLength &&
    oldLines[oldEnd - 1] === newLines[newEnd - 1]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefixLength; i += 1) {
    ops.push({ type: 'equal', line: oldLines[i] });
  }

  const middleOld = oldLines.slice(prefixLength, oldEnd);
  const middleNew = newLines.slice(prefixLength, newEnd);
  if (middleOld.length === 0) {
    for (const line of middleNew) ops.push({ type: 'insert', line });
  } else if (middleNew.length === 0) {
    for (const line of middleOld) ops.push({ type: 'delete', line });
  } else if (middleOld.length * middleNew.length <= 4_000_000) {
    ops.push(...lcsOps(middleOld, middleNew));
  } else {
    for (const line of middleOld) ops.push({ type: 'delete', line });
    for (const line of middleNew) ops.push({ type: 'insert', line });
  }

  for (let i = oldEnd; i < oldLines.length; i += 1) {
    ops.push({ type: 'equal', line: oldLines[i] });
  }
  return ops;
}

function lcsOps(oldLines: string[], newLines: string[]): DiffOp[] {
  const n = oldLines.length;
  const m = newLines.length;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);

  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (oldLines[i] === newLines[j]) {
        table[i * width + j] = table[(i + 1) * width + j + 1] + 1;
      } else {
        const down = table[(i + 1) * width + j];
        const right = table[i * width + j + 1];
        table[i * width + j] = down >= right ? down : right;
      }
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ type: 'equal', line: oldLines[i] });
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      ops.push({ type: 'delete', line: oldLines[i] });
      i += 1;
    } else {
      ops.push({ type: 'insert', line: newLines[j] });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ type: 'delete', line: oldLines[i] });
    i += 1;
  }
  while (j < m) {
    ops.push({ type: 'insert', line: newLines[j] });
    j += 1;
  }
  return ops;
}

export function countChanges(ops: readonly DiffOp[]): ChangeCounts {
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.type === 'insert') added += 1;
    else if (op.type === 'delete') removed += 1;
  }
  return { added, removed };
}

export function formatDiff(ops: readonly DiffOp[]): string {
  let oldLine = 1;
  let newLine = 1;
  const items = ops.map((op) => {
    if (op.type === 'equal') {
      const item = { op, newLine };
      oldLine += 1;
      newLine += 1;
      return item;
    }
    if (op.type === 'delete') {
      oldLine += 1;
      return { op, newLine: null };
    }
    const item = { op, newLine };
    newLine += 1;
    return item;
  });

  const changedIndexes: number[] = [];
  for (let i = 0; i < items.length; i += 1) {
    if (items[i].op.type !== 'equal') changedIndexes.push(i);
  }
  if (changedIndexes.length === 0) return '';

  const ranges: Array<{ start: number; end: number }> = [];
  for (const index of changedIndexes) {
    const start = Math.max(0, index - CONTEXT_LINES);
    const end = Math.min(items.length - 1, index + CONTEXT_LINES);
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end + 1) {
      if (end > last.end) last.end = end;
    } else {
      ranges.push({ start, end });
    }
  }

  const output: string[] = [];
  for (const range of ranges) {
    for (let i = range.start; i <= range.end; i += 1) {
      const item = items[i];
      if (item.op.type === 'delete' || item.newLine === null) continue;
      output.push(`${item.newLine}\t${item.op.line}`);
    }
  }
  return output.join('\n');
}

export function buildReminder(entries: readonly ReminderEntry[]): string {
  const header = '<system-reminder>';
  const footer = '</system-reminder>';
  const detailedText = (entry: Extract<ReminderEntry, { kind: 'detailed' }>) =>
    `${DETECTED_HEADER(entry.path)}\n${entry.fragment}`;
  const omittedText = (entry: { path: string }) =>
    `${entry.path} ${OMITTED_SUFFIX}`;

  let estimatedBytes = Buffer.byteLength(`${header}\n${footer}`, 'utf8');
  for (const entry of entries) {
    const rendered =
      entry.kind === 'detailed' ? omittedText(entry) : entry.text;
    estimatedBytes += Buffer.byteLength(`${rendered}\n`, 'utf8');
  }

  let detailedCount = 0;
  const rendered: string[] = [];
  for (const entry of entries) {
    if (entry.kind !== 'detailed') {
      rendered.push(entry.text);
      continue;
    }
    const omitted = omittedText(entry);
    if (detailedCount < MAX_DETAILED_FILES) {
      const full = detailedText(entry);
      const extraBytes =
        Buffer.byteLength(full, 'utf8') - Buffer.byteLength(omitted, 'utf8');
      if (estimatedBytes + extraBytes <= MAX_PROMPT_BYTES) {
        rendered.push(full);
        estimatedBytes += extraBytes;
        detailedCount += 1;
        continue;
      }
    }
    rendered.push(omitted);
  }

  return `${header}\n${rendered.join('\n')}\n${footer}`;
}
