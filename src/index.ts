import { Plugin } from '@opencode/plugin';
import { FileTracker } from './tracker';

export * from './diff';
export * from './tracker';

export const PLUGIN_ID = 'opencode-diff-reminder';

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const tracker = new FileTracker({ cwd: ctx.location.directory });

    await ctx.tool.hook('execute.before', async (event) => {
      await tracker.assertWriteAllowed(
        String(event.sessionID),
        event.tool,
        event.input,
      );
    });

    await ctx.tool.hook('execute.after', async (event) => {
      if (event.status === 'error') return;
      await tracker.recordToolUse(
        String(event.sessionID),
        event.tool,
        event.input,
      );
    });

    await ctx.session.hook('prompt', async (event) => {
      await tracker.recordPromptMentions(
        String(event.sessionID),
        event.prompt.text,
      );
    });

    await ctx.session.hook('context', async (event) => {
      const reminder = await tracker.buildReminder(String(event.sessionID));
      if (reminder) {
        event.system.push({ type: 'text', text: reminder });
        if (Array.isArray(event.messages)) {
          event.messages.push({
            role: 'user',
            content: [{ type: 'text', text: reminder }],
          } as (typeof event.messages)[number]);
        }
      }
    });

    const abort = new AbortController();
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ['session.deleted'],
          signal: abort.signal,
        })) {
          tracker.deleteSession(String(event.data.sessionID));
        }
      } catch (error) {
        if (!abort.signal.aborted) {
          console.error('opencode-diff-reminder: event subscription failed', error);
        }
      }
    })();

    return () => {
      abort.abort();
      tracker.clear();
    };
  },
});
