import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { internal } from './_generated/api';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');

const TEAM_ID = 'T_TEST';

async function seedWorkspace(t: ReturnType<typeof convexTest>) {
  return await t.mutation(internal.subscribers.upsertSlackWorkspace, {
    accessToken: 'xoxb-test-token',
    botUserId: 'B_TEST',
    teamId: TEAM_ID,
    teamName: 'Test Workspace',
  });
}

describe('Slack events handler', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('removes only the uninstalled workspace and drains large subscriptions and legacy records', async () => {
    vi.useFakeTimers();
    try {
      const t = convexTest(schema, modules);
      const subscriberId = await seedWorkspace(t);
      const other = await t.mutation(
        internal.subscribers.upsertSlackWorkspace,
        {
          teamId: 'T_OTHER',
          teamName: 'Other',
          botUserId: 'B',
          accessToken: 'token',
        },
      );
      const packageId = await t.mutation(internal.packages.upsertVersion, {
        name: 'pkg',
        version: '1.0.0',
      });
      await t.run(async (ctx) => {
        for (let i = 0; i < 101; i++)
          await ctx.db.insert('subscriptions', {
            subscriberId,
            packageId,
            userId: 'U' + i,
            subscriptionDate: 1,
            lastNotifiedVersion: '1.0.0',
          });
        const checkId = await ctx.db.insert('pendingReleaseChecks', {
          subscriberId,
          channelId: 'C',
          messageTs: '1',
          fullText: 'text',
          retryCount: 0,
        });
        await ctx.db.insert('pendingReleaseCheckPackages', {
          checkId,
          packageIndex: 0,
          name: 'pkg',
          fromVersion: '1.0.0',
          toVersion: '2.0.0',
          updateType: 'major',
          originalLine: 'line',
          lineStatus: 'pending',
        });
      });
      const eventTime = Math.floor(Date.now() / 1000);
      await t.mutation(internal.subscribers.uninstallSlack, {
        teamId: TEAM_ID,
        eventTime,
      });
      expect(
        await t.query(internal.subscribers.getSlackDetails, { subscriberId }),
      ).toBeNull();
      expect(
        await t.query(internal.subscribers.getById, { subscriberId }),
      ).toBeNull();
      vi.advanceTimersByTime(2000);
      const fresh = await seedWorkspace(t);
      await t.mutation(internal.subscribers.uninstallSlack, {
        teamId: TEAM_ID,
        eventTime,
      });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(
        await t.query(internal.subscriptions.getBySubscriber, { subscriberId }),
      ).toEqual([]);
      await t.run(async (ctx) => {
        expect(await ctx.db.query('pendingReleaseChecks').first()).toBeNull();
        expect(
          await ctx.db.query('pendingReleaseCheckPackages').first(),
        ).toBeNull();
        expect(await ctx.db.get(packageId)).toBeTruthy();
      });
      for (const id of [other, fresh])
        expect(
          await t.query(internal.subscribers.getSlackDetails, {
            subscriberId: id,
          }),
        ).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('requires repeated confirmed Discord absence and resets after membership returns', async () => {
    vi.useFakeTimers();
    try {
      const t = convexTest(schema, modules);
      vi.stubEnv('DISCORD_BOT_TOKEN', 'test');
      vi.stubEnv('DISCORD_APPLICATION_ID', '123');
      const subscriberId = await t.mutation(
        internal.subscribers.upsertDiscordGuild,
        { guildId: '456', guildName: 'Server' },
      );
      const check = async (status: number, code?: number) => {
        vi.stubGlobal(
          'fetch',
          vi
            .fn()
            .mockResolvedValueOnce(Response.json({ id: '123' }))
            .mockResolvedValueOnce(
              Response.json({ id: '456', code }, { status }),
            ),
        );
        await t.action(internal.subscribers.checkDiscordMembership, {
          cursor: null,
        });
        return t.query(internal.subscribers.getById, { subscriberId });
      };
      expect((await check(403, 50013))?.missingSince).toBeUndefined();
      expect((await check(403, 50001))?.missingSince).toBeDefined();
      vi.advanceTimersByTime(86400000);
      expect(await check(503)).toBeTruthy();
      expect((await check(200))?.missingSince).toBeUndefined();
      expect(await check(404, 10004)).toBeTruthy();
      expect(await check(404, 10004)).toBeTruthy();
      vi.advanceTimersByTime(86400000);
      expect(await check(404, 10004)).toBeNull();
      expect(
        await t.query(internal.subscribers.getDiscordDetails, { subscriberId }),
      ).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it('marks workspace inactive on tokens_revoked', async () => {
    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);

    await t.mutation(internal.subscribers.setInactive, { teamId: TEAM_ID });

    const subscriber = await t.query(internal.subscribers.getById, {
      subscriberId,
    });
    expect(subscriber?.active).toBe(false);
  });

  it('reinstalling reactivates a previously inactive workspace', async () => {
    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);

    await t.mutation(internal.subscribers.setInactive, { teamId: TEAM_ID });

    // Reinstall
    await t.mutation(internal.subscribers.upsertSlackWorkspace, {
      accessToken: 'xoxb-new-token',
      botUserId: 'B_TEST',
      teamId: TEAM_ID,
      teamName: 'Test Workspace',
    });

    const subscriber = await t.query(internal.subscribers.getById, {
      subscriberId,
    });
    expect(subscriber?.active).toBe(true);
  });

  it('polling skips inactive subscribers', async () => {
    const sentTo: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;

        if (url.startsWith('https://registry.npmjs.org/')) {
          return new Response(
            JSON.stringify({
              'dist-tags': { latest: '2.0.0' },
              repository: 'github:test/pkg',
              versions: { '1.0.0': {}, '2.0.0': {} },
            }),
            { headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (url === 'https://slack.com/api/chat.postMessage') {
          sentTo.push(url);
          return new Response(JSON.stringify({ ok: true }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }

        throw new Error(`Unhandled fetch: ${url}`);
      }),
    );

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);

    const packageId = await t.mutation(internal.packages.upsertVersion, {
      name: 'my-pkg',
      version: '1.0.0',
      ecosystem: 'npm',
    });

    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '1.0.0',
      minUpdateType: 'patch',
      userId: 'U_ALICE',
    });

    // Mark workspace inactive
    await t.mutation(internal.subscribers.setInactive, { teamId: TEAM_ID });

    await t.action(internal.polling.checkForUpdates, {});

    // No messages should have been sent to the inactive workspace
    expect(sentTo).toHaveLength(0);
  });
});
