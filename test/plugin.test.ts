import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import plugin, { DETECTED_HEADER, MODIFIED_MESSAGE, PLUGIN_ID } from '../src/index';

const cleanups: Array<() => Promise<void>> = [];

async function makeWorkspace() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opencode-diff-reminder-plugin-'));
  const cwd = path.join(dir, 'project');
  await fs.mkdir(cwd, { recursive: true });
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return { dir, cwd };
}

async function writeWithMtime(filePath: string, content: string, mtimeMs: number) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf8');
  const date = new Date(mtimeMs);
  await fs.utimes(filePath, date, date);
}

class FakeEventQueue {
  private queue: unknown[] = [];
  private wake: (() => void) | undefined;
  aborted = false;

  push(event: unknown) {
    this.queue.push(event);
    this.wake?.();
    this.wake = undefined;
  }

  subscribe = ({ signal }: { signal?: AbortSignal }) => {
    const self = this;
    return {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            while (true) {
              if (self.queue.length > 0) {
                return { value: self.queue.shift(), done: false };
              }
              if (signal?.aborted) {
                self.aborted = true;
                return { value: undefined, done: true };
              }
              await new Promise<void>((resolve) => {
                const onAbort = () => {
                  signal?.removeEventListener('abort', onAbort);
                  resolve();
                };
                signal?.addEventListener('abort', onAbort, { once: true });
                self.wake = resolve;
              });
            }
          },
        };
      },
    };
  };
}

function makeFakeContext(cwd: string) {
  const toolHooks = new Map<string, (event: any) => Promise<void> | void>();
  const sessionHooks = new Map<string, (event: any) => Promise<void> | void>();
  const events = new FakeEventQueue();
  const ctx = {
    location: { directory: cwd },
    options: {},
    tool: {
      hook: async (name: string, callback: (event: any) => Promise<void> | void) => {
        toolHooks.set(name, callback);
        return { dispose: async () => {} };
      },
    },
    session: {
      hook: async (name: string, callback: (event: any) => Promise<void> | void) => {
        sessionHooks.set(name, callback);
        return { dispose: async () => {} };
      },
    },
    event: { subscribe: events.subscribe },
  };
  return { ctx, toolHooks, sessionHooks, events };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

describe('OpenCode plugin integration', () => {
  test('registers the V2 hooks and uses the fixed plugin id', async () => {
    const ws = await makeWorkspace();
    expect(plugin.id).toBe(PLUGIN_ID);
    expect(plugin.id).toBe('opencode-diff-reminder');
    const fake = makeFakeContext(ws.cwd);
    const cleanup = await plugin.setup(fake.ctx as any);
    expect([...fake.toolHooks.keys()].sort()).toEqual([
      'execute.after',
      'execute.before',
    ]);
    expect([...fake.sessionHooks.keys()].sort()).toEqual(['context', 'prompt']);
    await cleanup?.();
    expect(fake.events.aborted).toBe(true);
  });

  test('tracks edits, protects writes and injects reminders into system context', async () => {
    const ws = await makeWorkspace();
    const fake = makeFakeContext(ws.cwd);
    await plugin.setup(fake.ctx as any);
    const after = fake.toolHooks.get('execute.after')!;
    const before = fake.toolHooks.get('execute.before')!;
    const prompt = fake.sessionHooks.get('prompt')!;
    const context = fake.sessionHooks.get('context')!;

    const file = path.join(ws.cwd, 'notes.txt');
    await writeWithMtime(file, 'one\ntwo\n', 1700000000000);
    await after({
      tool: 'read',
      sessionID: 's1',
      status: 'completed',
      input: { path: file },
    });

    await writeWithMtime(file, 'one\nTWO\n', 1700000005000);
    await expect(
      before({ tool: 'write', sessionID: 's1', input: { path: file } }),
    ).rejects.toThrow(MODIFIED_MESSAGE);

    const promptEvent = { sessionID: 's1', prompt: { text: 'what changed?' } };
    await prompt(promptEvent);
    const contextEvent = { sessionID: 's1', system: [] as unknown[], messages: [] as unknown[] };
    await context(contextEvent);
    expect(contextEvent.system).toHaveLength(1);
    const text = (contextEvent.system[0] as { type: string; text: string }).text;
    expect((contextEvent.system[0] as { type: string }).type).toBe('text');
    expect(text).toContain(DETECTED_HEADER(file));
    expect(text).toContain('2\tTWO');
    expect(contextEvent.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text }] },
    ]);

    const secondContext = { sessionID: 's1', system: [] as unknown[], messages: [] as unknown[] };
    await context(secondContext);
    expect(secondContext.system).toEqual([]);
    expect(secondContext.messages).toEqual([]);
  });

  test('puts the reminder after stale history so the model sees the current file state', async () => {
    const ws = await makeWorkspace();
    const fake = makeFakeContext(ws.cwd);
    await plugin.setup(fake.ctx as any);
    const after = fake.toolHooks.get('execute.after')!;
    const context = fake.sessionHooks.get('context')!;
    const file = path.join(ws.cwd, 'local', 'fact.txt');
    await writeWithMtime(file, 'красный щенок нюхает цветы\n', 1700000000000);
    await after({
      tool: 'read',
      sessionID: 's1',
      status: 'completed',
      input: { path: 'local/fact.txt' },
    });
    await writeWithMtime(file, 'синий щенок нюхает цветы\n', 1700000005000);

    const messages: unknown[] = [
      { role: 'user', content: [{ type: 'text', text: 'какого цвета щенок?' }] },
      {
        role: 'tool',
        content: [{ type: 'text', text: 'Read file local/fact.txt\n1: красный щенок нюхает цветы' }],
      },
    ];
    const contextEvent = { sessionID: 's1', system: [] as unknown[], messages };
    await context(contextEvent);

    const last = messages[messages.length - 1] as { role: string; content: Array<{ text: string }> };
    expect(last.role).toBe('user');
    expect(last.content[0].text).toContain('1\tсиний щенок нюхает цветы');
    expect(last.content[0].text).not.toContain('1\tкрасный щенок нюхает цветы');
  });

  test('excludes @mentioned files for the current turn and clears on the next prompt', async () => {
    const ws = await makeWorkspace();
    const fake = makeFakeContext(ws.cwd);
    await plugin.setup(fake.ctx as any);
    const prompt = fake.sessionHooks.get('prompt')!;
    const context = fake.sessionHooks.get('context')!;
    const file = path.join(ws.cwd, 'mentioned.txt');
    await writeWithMtime(file, 'v1\n', 1700000000000);

    await prompt({
      sessionID: 's1',
      prompt: { text: 'look at @mentioned.txt' },
    });
    const first = { sessionID: 's1', system: [] as unknown[] };
    await context(first);
    expect(first.system).toEqual([]);

    await writeWithMtime(file, 'v2\n', 1700000005000);
    const sameTurn = { sessionID: 's1', system: [] as unknown[] };
    await context(sameTurn);
    expect(sameTurn.system).toEqual([]);

    await prompt({ sessionID: 's1', prompt: { text: 'next question' } });
    const nextTurn = { sessionID: 's1', system: [] as unknown[] };
    await context(nextTurn);
    expect(nextTurn.system).toHaveLength(1);
    expect((nextTurn.system[0] as { text: string }).text).toContain('1\tv2');
  });

  test('cleans up session state when session.deleted arrives and on plugin unload', async () => {
    const ws = await makeWorkspace();
    const fake = makeFakeContext(ws.cwd);
    const cleanup = await plugin.setup(fake.ctx as any);
    await tick();
    const after = fake.toolHooks.get('execute.after')!;
    const context = fake.sessionHooks.get('context')!;
    const file = path.join(ws.cwd, 'session.txt');
    await writeWithMtime(file, 'v1\n', 1700000000000);
    await after({
      tool: 'read',
      sessionID: 's1',
      status: 'completed',
      input: { path: file },
    });
    await writeWithMtime(file, 'v2\n', 1700000005000);

    fake.events.push({ type: 'session.deleted', data: { sessionID: 's1' } });
    await tick();
    await tick();

    const contextEvent = { sessionID: 's1', system: [] as unknown[] };
    await context(contextEvent);
    expect(contextEvent.system).toEqual([]);

    await cleanup?.();
    expect(fake.events.aborted).toBe(true);
  });

  test('ignores failed tool executions and supports all documented path keys', async () => {
    const ws = await makeWorkspace();
    const fake = makeFakeContext(ws.cwd);
    await plugin.setup(fake.ctx as any);
    const after = fake.toolHooks.get('execute.after')!;
    const prompt = fake.sessionHooks.get('prompt')!;
    const context = fake.sessionHooks.get('context')!;
    const file = path.join(ws.cwd, 'keys.txt');
    await writeWithMtime(file, 'v1\n', 1700000000000);

    await after({
      tool: 'read',
      sessionID: 's1',
      status: 'error',
      input: { path: file },
    });
    await writeWithMtime(file, 'v2\n', 1700000005000);
    await prompt({ sessionID: 's1', prompt: { text: '' } });
    const noCache = { sessionID: 's1', system: [] as unknown[] };
    await context(noCache);
    expect(noCache.system).toEqual([]);

    await after({
      tool: 'read',
      sessionID: 's2',
      status: 'completed',
      input: { args: { filePath: file } },
    });
    await writeWithMtime(file, 'v3\n', 1700000010000);
    await prompt({ sessionID: 's2', prompt: { text: '' } });
    const cached = { sessionID: 's2', system: [] as unknown[] };
    await context(cached);
    expect(cached.system).toHaveLength(1);
    expect((cached.system[0] as { text: string }).text).toContain('1\tv3');
  });
});
