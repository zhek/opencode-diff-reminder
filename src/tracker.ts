import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildReminder,
  countChanges,
  DELETED_MESSAGE,
  diffLines,
  formatDiff,
  LARGE_MESSAGE,
  MAX_DIFF_BYTES_PER_FILE,
  MAX_DIFF_LINES_PER_FILE,
  normalizeText,
  SIGNIFICANT_MESSAGE,
  splitLines,
  type ReminderEntry,
} from './diff';

export const MAX_FILE_BYTES = 1_048_576;
export const MAX_CACHE_FILES = 100;

export const MODIFIED_MESSAGE =
  'File has been modified since read, either by the user or by a linter. Read it again before attempting to write it.';

export interface FileSnapshot {
  content: string;
  mtimeMs: number;
  lastAccess: number;
}

export interface SessionCache {
  files: Map<string, FileSnapshot>;
  mentioned: Set<string>;
}

export interface TrackerOptions {
  cwd?: string;
  now?: () => number;
  homeDir?: string;
}

const UNESCAPE_REGEX = /\\([ \t()[\]{};|*?$`'"#&<>!~,])/g;
const URL_CHAR_REGEX = /[^A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/;

function unescapeShellSpecials(value: string): string {
  return value.replace(UNESCAPE_REGEX, '$1');
}

export function parseAtMentions(prompt: unknown): string[] {
  if (typeof prompt !== 'string' || prompt.length === 0) return [];
  const mentions: string[] = [];
  const seen = new Set<string>();
  let currentIndex = 0;

  while (currentIndex < prompt.length) {
    let atIndex = -1;
    let searchIndex = currentIndex;
    while (searchIndex < prompt.length) {
      if (
        prompt[searchIndex] === '@' &&
        (searchIndex === 0 || prompt[searchIndex - 1] !== '\\')
      ) {
        atIndex = searchIndex;
        break;
      }
      searchIndex += 1;
    }
    if (atIndex === -1) break;

    const isUrlRef = /^https?:\/\//i.test(prompt.slice(atIndex + 1));
    let pathEndIndex = atIndex + 1;
    let inEscape = false;
    while (pathEndIndex < prompt.length) {
      const char = prompt[pathEndIndex];
      if (inEscape) {
        inEscape = false;
      } else if (char === '\\') {
        inEscape = true;
      } else if (isUrlRef) {
        if (URL_CHAR_REGEX.test(char)) break;
      } else if (/[,\s;!?()[\]{}]/.test(char)) {
        break;
      } else if (char === '.') {
        const nextChar =
          pathEndIndex + 1 < prompt.length ? prompt[pathEndIndex + 1] : '';
        if (nextChar === '' || /\s/.test(nextChar)) break;
      }
      pathEndIndex += 1;
    }

    let rawAtPath = prompt.slice(atIndex, pathEndIndex);
    if (isUrlRef) {
      const trimmed = rawAtPath.replace(/[.,;:!?]+$/, '');
      pathEndIndex = atIndex + trimmed.length;
      rawAtPath = trimmed;
    }
    currentIndex = pathEndIndex;

    if (isUrlRef || rawAtPath === '@') continue;
    let pathName = rawAtPath.slice(1);
    if (process.platform !== 'win32') {
      pathName = unescapeShellSpecials(pathName);
    }
    if (!pathName) continue;
    if (/^(ext:|session:|mcp:)/i.test(pathName)) continue;
    if (!seen.has(pathName)) {
      seen.add(pathName);
      mentions.push(pathName);
    }
  }
  return mentions;
}

export function expandHome(
  rawPath: string,
  homeDir: string = os.homedir(),
): string {
  if (rawPath === '~') return homeDir;
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(homeDir, rawPath.slice(2));
  }
  return rawPath;
}

export function resolvePath(
  rawPath: string,
  cwd: string = process.cwd(),
  homeDir?: string,
): string {
  return path.resolve(cwd, expandHome(rawPath, homeDir));
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readPathField(input: unknown): string | undefined {
  const record = asRecord(input);
  if (!record) return undefined;
  for (const key of ['filePath', 'file_path', 'path']) {
    const value = record[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

export function extractToolPath(toolInput: unknown): string | undefined {
  const direct = readPathField(toolInput);
  if (direct) return direct;
  const record = asRecord(toolInput);
  if (!record) return undefined;
  return readPathField(record.args);
}

export class FileTracker {
  readonly sessions = new Map<string, SessionCache>();
  cwd: string;
  homeDir?: string;
  private readonly now: () => number;
  private accessClock = 0;

  constructor(options: TrackerOptions = {}) {
    this.cwd = options.cwd ?? process.cwd();
    this.homeDir = options.homeDir;
    this.now = options.now ?? Date.now;
  }

  private nextAccess(): number {
    const current = this.now();
    this.accessClock =
      current > this.accessClock ? current : this.accessClock + 1;
    return this.accessClock;
  }

  private getSession(sessionID: string): SessionCache {
    let session = this.sessions.get(sessionID);
    if (!session) {
      session = { files: new Map(), mentioned: new Set() };
      this.sessions.set(sessionID, session);
    }
    return session;
  }

  private evictLru(files: Map<string, FileSnapshot>): void {
    while (files.size > MAX_CACHE_FILES) {
      let oldestKey: string | null = null;
      let oldestValue = Infinity;
      for (const [key, entry] of files) {
        const value = Number(entry.lastAccess);
        const comparable = Number.isFinite(value) ? value : 0;
        if (oldestKey === null || comparable < oldestValue) {
          oldestKey = key;
          oldestValue = comparable;
        }
      }
      if (oldestKey === null) break;
      files.delete(oldestKey);
    }
  }

  private async refreshSnapshot(
    session: SessionCache,
    absPath: string,
  ): Promise<boolean> {
    let cacheable = false;
    let content = '';
    let stats: Awaited<ReturnType<typeof fs.stat>> | undefined;
    try {
      stats = await fs.stat(absPath);
      if (stats.isFile() && stats.size <= MAX_FILE_BYTES) {
        content = normalizeText(await fs.readFile(absPath, 'utf8'));
        cacheable = true;
      }
    } catch {
      cacheable = false;
    }

    if (cacheable && stats) {
      session.files.set(absPath, {
        content,
        mtimeMs: Number(stats.mtimeMs),
        lastAccess: this.nextAccess(),
      });
      this.evictLru(session.files);
      return true;
    }
    if (session.files.has(absPath)) {
      session.files.delete(absPath);
      return true;
    }
    return false;
  }

  async recordToolUse(
    sessionID: string,
    tool: string,
    toolInput: unknown,
  ): Promise<boolean> {
    if (tool !== 'read' && tool !== 'write' && tool !== 'edit') return false;
    const rawPath = extractToolPath(toolInput);
    if (!rawPath) return false;
    const absPath = resolvePath(rawPath, this.cwd, this.homeDir);
    return this.refreshSnapshot(this.getSession(sessionID), absPath);
  }

  async assertWriteAllowed(
    sessionID: string,
    tool: string,
    toolInput: unknown,
  ): Promise<void> {
    if (tool !== 'write' && tool !== 'edit') return;
    const rawPath = extractToolPath(toolInput);
    if (!rawPath) return;
    const absPath = resolvePath(rawPath, this.cwd, this.homeDir);
    const files = this.sessions.get(sessionID)?.files;
    if (!files) return;
    const cached = files.get(absPath);
    if (!cached) return;

    let stats: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stats = await fs.stat(absPath);
    } catch (error) {
      if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
        files.delete(absPath);
      }
      return;
    }

    if (!stats.isFile()) {
      files.delete(absPath);
      return;
    }
    if (Number(stats.mtimeMs) === cached.mtimeMs) return;
    if (stats.size > MAX_FILE_BYTES) throw new Error(MODIFIED_MESSAGE);

    let content: string;
    try {
      content = normalizeText(await fs.readFile(absPath, 'utf8'));
    } catch (error) {
      if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
        files.delete(absPath);
        return;
      }
      throw new Error(MODIFIED_MESSAGE);
    }

    if (content === cached.content) {
      cached.mtimeMs = Number(stats.mtimeMs);
      cached.lastAccess = this.nextAccess();
      return;
    }
    throw new Error(MODIFIED_MESSAGE);
  }

  async recordPromptMentions(
    sessionID: string,
    prompt: unknown,
  ): Promise<string[]> {
    const session = this.getSession(sessionID);
    session.mentioned.clear();
    const resolved: string[] = [];
    for (const rawPath of parseAtMentions(prompt)) {
      const absPath = resolvePath(rawPath, this.cwd, this.homeDir);
      resolved.push(absPath);
      session.mentioned.add(absPath);
      await this.refreshSnapshot(session, absPath);
    }
    return resolved;
  }

  async buildReminder(sessionID: string): Promise<string | undefined> {
    const session = this.sessions.get(sessionID);
    if (!session || session.files.size === 0) return undefined;
    const entries: ReminderEntry[] = [];

    for (const [absPath, cached] of Array.from(session.files.entries())) {
      if (session.mentioned.has(absPath)) continue;

      let stats: Awaited<ReturnType<typeof fs.stat>>;
      try {
        stats = await fs.stat(absPath);
      } catch (error) {
        if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
          session.files.delete(absPath);
          entries.push({ kind: 'text', text: DELETED_MESSAGE(absPath) });
        }
        continue;
      }

      if (!stats.isFile()) {
        session.files.delete(absPath);
        entries.push({ kind: 'text', text: DELETED_MESSAGE(absPath) });
        continue;
      }

      if (Number(stats.mtimeMs) === cached.mtimeMs) continue;

      if (stats.size > MAX_FILE_BYTES) {
        session.files.delete(absPath);
        entries.push({ kind: 'text', text: LARGE_MESSAGE(absPath) });
        continue;
      }

      let content: string;
      try {
        content = normalizeText(await fs.readFile(absPath, 'utf8'));
      } catch {
        continue;
      }

      if (content === cached.content) {
        cached.mtimeMs = Number(stats.mtimeMs);
        cached.lastAccess = this.nextAccess();
        continue;
      }

      const oldContent =
        typeof cached.content === 'string' ? cached.content : '';
      const ops = diffLines(splitLines(oldContent), splitLines(content));
      const { added, removed } = countChanges(ops);
      cached.content = content;
      cached.mtimeMs = Number(stats.mtimeMs);
      cached.lastAccess = this.nextAccess();

      if (added + removed === 0) continue;

      const fragment = formatDiff(ops);
      const fragmentBytes = Buffer.byteLength(fragment, 'utf8');
      const fragmentLines = fragment === '' ? 0 : fragment.split('\n').length;
      if (
        fragment === '' ||
        fragmentLines > MAX_DIFF_LINES_PER_FILE ||
        fragmentBytes > MAX_DIFF_BYTES_PER_FILE
      ) {
        entries.push({
          kind: 'text',
          text: SIGNIFICANT_MESSAGE(absPath, added, removed),
        });
      } else {
        entries.push({ kind: 'detailed', path: absPath, fragment });
      }
    }

    if (entries.length === 0) return undefined;
    return buildReminder(entries);
  }

  deleteSession(sessionID: string): void {
    this.sessions.delete(sessionID);
  }

  clear(): void {
    this.sessions.clear();
  }
}
