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

function makeNpmFetch(
  versions: Record<string, string>,
  { repositoryLookupFails = false } = {},
) {
  // versions: { [packageName]: latestVersion }
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (url.startsWith('https://registry.npmjs.org/')) {
      const [pkg, versionTag] = url
        .replace('https://registry.npmjs.org/', '')
        .split('/');
      const latest = versions[decodeURIComponent(pkg)] ?? '1.0.0';
      if (versionTag && repositoryLookupFails) {
        return new Response(null, { status: 503 });
      }
      if (versionTag) {
        return new Response(
          JSON.stringify({ version: latest, repository: `github:test/${pkg}` }),
          { headers: { 'Content-Type': 'application/json' } },
        );
      }
      const etag = `"etag-${pkg}-${latest}"`;
      const ifNoneMatch = new Headers(init?.headers).get('If-None-Match');
      if (ifNoneMatch === etag) {
        return new Response(null, { status: 304, headers: { ETag: etag } });
      }
      return new Response(
        JSON.stringify({
          'dist-tags': { latest },
          versions: { '1.0.0': {}, [latest]: {} },
        }),
        { headers: { 'Content-Type': 'application/json', ETag: etag } },
      );
    }

    if (url === 'https://slack.com/api/chat.postMessage') {
      return new Response(JSON.stringify({ ok: true, ts: '123.456' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (
      url === 'https://slack.com/api/reactions.add' ||
      url === 'https://slack.com/api/reactions.remove' ||
      url === 'https://slack.com/api/chat.update'
    ) {
      return new Response(JSON.stringify({ ok: true }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    throw new Error(`Unhandled fetch: ${url}`);
  });
}

describe('polling', () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('sends a DM notification when a tracked package has an update', async () => {
    const fetchMock = makeNpmFetch({ react: '19.0.0' });
    vi.stubGlobal('fetch', fetchMock);

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);

    const packageId = await t.mutation(internal.packages.upsertVersion, {
      name: 'react',
      version: '18.2.0',
      ecosystem: 'npm',
    });

    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '18.2.0',
      minUpdateType: 'patch',
      userId: 'U_ALICE',
    });

    await t.action(internal.polling.checkForUpdates, {});

    // Package version should be updated
    const pkg = await t.query(internal.packages.getByName, { name: 'react' });
    expect(pkg?.currentVersion).toBe('19.0.0');

    // lastNotifiedVersion should be stamped
    const subs = await t.query(internal.subscriptions.getBySubscriber, {
      subscriberId,
    });
    expect(subs[0].lastNotifiedVersion).toBe('19.0.0');

    // DM should have been sent (chat.postMessage called)
    const postCalls = fetchMock.mock.calls.filter(
      ([input]: [string | URL | Request, RequestInit?]) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : (input as Request).url;
        return url === 'https://slack.com/api/chat.postMessage';
      },
    );
    expect(postCalls.length).toBeGreaterThan(0);
  });

  it('stores the registry ETag and sends it as If-None-Match on the next poll', async () => {
    const fetchMock = makeNpmFetch({ react: '18.2.0' }); // already up to date
    vi.stubGlobal('fetch', fetchMock);

    const t = convexTest(schema, modules);
    await t.mutation(internal.packages.upsertVersion, {
      name: 'react',
      version: '18.2.0',
      ecosystem: 'npm',
    });

    await t.action(internal.polling.checkForUpdates, {});

    const pkg = await t.query(internal.packages.getByName, { name: 'react' });
    expect(pkg?.etag).toBe('"etag-react-18.2.0"');
    expect(pkg?.currentVersion).toBe('18.2.0');

    // Second poll must be conditional and get a 304 back.
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 60_000);
    try {
      await t.action(internal.polling.checkForUpdates, {});
    } finally {
      vi.useRealTimers();
    }

    const registryCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).startsWith('https://registry.npmjs.org/'),
    );
    expect(registryCalls).toHaveLength(2);
    expect(new Headers(registryCalls[0][1]?.headers).get('If-None-Match')).toBe(
      null,
    );
    expect(new Headers(registryCalls[1][1]?.headers).get('If-None-Match')).toBe(
      '"etag-react-18.2.0"',
    );

    const after = await t.query(internal.packages.getByName, { name: 'react' });
    expect(after?.currentVersion).toBe('18.2.0');
    expect(after?.etag).toBe('"etag-react-18.2.0"');
    expect(after?.lastChecked).toBeGreaterThan(pkg?.lastChecked ?? 0);
  });

  it('still detects a new version when a stale ETag no longer matches', async () => {
    const fetchMock = makeNpmFetch({ react: '19.0.0' });
    vi.stubGlobal('fetch', fetchMock);

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);
    const packageId = await t.mutation(internal.packages.upsertVersion, {
      name: 'react',
      version: '18.2.0',
      ecosystem: 'npm',
      etag: '"etag-react-18.2.0"',
    });
    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '18.2.0',
      minUpdateType: 'patch',
      userId: 'U_ALICE',
    });

    await t.action(internal.polling.checkForUpdates, {});

    const pkg = await t.query(internal.packages.getByName, { name: 'react' });
    expect(pkg?.currentVersion).toBe('19.0.0');
    expect(pkg?.etag).toBe('"etag-react-19.0.0"');
  });

  it('does not notify when update type is below the subscription threshold', async () => {
    const fetchMock = makeNpmFetch({ react: '18.3.0' }); // patch update
    vi.stubGlobal('fetch', fetchMock);

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);

    const packageId = await t.mutation(internal.packages.upsertVersion, {
      name: 'react',
      version: '18.2.0',
      ecosystem: 'npm',
    });

    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '18.2.0',
      minUpdateType: 'major', // only wants major updates
      userId: 'U_ALICE',
    });

    await t.action(internal.polling.checkForUpdates, {});

    // lastNotifiedVersion should NOT be updated — threshold not met
    const subs = await t.query(internal.subscriptions.getBySubscriber, {
      subscriberId,
    });
    expect(subs[0].lastNotifiedVersion).toBe('18.2.0');

    const postCalls = fetchMock.mock.calls.filter(
      ([input]: [string | URL | Request, RequestInit?]) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : (input as Request).url;
        return url === 'https://slack.com/api/chat.postMessage';
      },
    );
    expect(postCalls).toHaveLength(0);
  });

  it('notifies both DM and channel subscribers independently', async () => {
    const fetchMock = makeNpmFetch({ react: '19.0.0' });
    vi.stubGlobal('fetch', fetchMock);

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);

    const packageId = await t.mutation(internal.packages.upsertVersion, {
      name: 'react',
      version: '18.2.0',
      ecosystem: 'npm',
    });

    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '18.2.0',
      minUpdateType: 'patch',
      userId: 'U_ALICE',
    });

    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '18.2.0',
      minUpdateType: 'patch',
      channelId: 'C_FRONTEND',
      channelName: 'frontend',
    });

    await t.action(internal.polling.checkForUpdates, {});

    // Both subscriptions should be stamped
    const subs = await t.query(internal.subscriptions.getBySubscriber, {
      subscriberId,
    });
    expect(subs.every((s) => s.lastNotifiedVersion === '19.0.0')).toBe(true);

    // Two separate chat.postMessage calls (one DM, one channel)
    const postCalls = fetchMock.mock.calls.filter(
      ([input]: [string | URL | Request, RequestInit?]) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : (input as Request).url;
        return url === 'https://slack.com/api/chat.postMessage';
      },
    );
    expect(postCalls).toHaveLength(2);
  });

  it('does not notify when package is already up to date', async () => {
    const fetchMock = makeNpmFetch({ react: '19.0.0' });
    vi.stubGlobal('fetch', fetchMock);

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);

    const packageId = await t.mutation(internal.packages.upsertVersion, {
      name: 'react',
      version: '19.0.0',
      ecosystem: 'npm',
    });

    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '19.0.0',
      minUpdateType: 'patch',
      userId: 'U_ALICE',
    });

    await t.action(internal.polling.checkForUpdates, {});

    const postCalls = fetchMock.mock.calls.filter(
      ([input]: [string | URL | Request, RequestInit?]) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : (input as Request).url;
        return url === 'https://slack.com/api/chat.postMessage';
      },
    );
    expect(postCalls).toHaveLength(0);
  });

  it('sends one final notification without queuing delayed enrichment', async () => {
    const fetchMock = makeNpmFetch({ react: '19.0.0' });
    vi.stubGlobal('fetch', fetchMock);

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);

    const packageId = await t.mutation(internal.packages.upsertVersion, {
      name: 'react',
      version: '18.2.0',
      ecosystem: 'npm',
    });

    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '18.2.0',
      minUpdateType: 'patch',
      userId: 'U_ALICE',
    });

    await t.action(internal.polling.checkForUpdates, {});

    const postCalls = fetchMock.mock.calls.filter(([input]) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : (input as Request).url;
      return url === 'https://slack.com/api/chat.postMessage';
    });
    expect(postCalls).toHaveLength(1);

    const pendingChecks = await t.run(async (ctx) =>
      ctx.db.query('pendingReleaseChecks').collect(),
    );
    expect(pendingChecks).toEqual([]);
  });

  it('includes GitHub release links in the notification', async () => {
    const fetchMock = makeNpmFetch({ react: '19.0.0' });
    vi.stubGlobal('fetch', fetchMock);

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);
    const packageId = await t.mutation(internal.packages.upsertVersion, {
      name: 'react',
      version: '18.2.0',
    });
    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '18.2.0',
      userId: 'U_ALICE',
    });

    await t.action(internal.polling.checkForUpdates, {});

    const post = fetchMock.mock.calls.find(
      ([input]) => String(input) === 'https://slack.com/api/chat.postMessage',
    );
    expect(String(post?.[1]?.body)).toContain(
      'https://github.com/test/react/releases/tag/v19.0.0',
    );
  });

  it('keeps the stored GitHub URL when the repository lookup fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      makeNpmFetch({ react: '19.0.0' }, { repositoryLookupFails: true }),
    );

    const t = convexTest(schema, modules);
    await t.mutation(internal.packages.upsertVersion, {
      name: 'react',
      version: '18.2.0',
      githubRepoUrl: 'https://github.com/facebook/react',
    });

    await t.action(internal.polling.checkForUpdates, {});

    const pkg = await t.query(internal.packages.getByName, { name: 'react' });
    expect(pkg?.currentVersion).toBe('19.0.0');
    expect(pkg?.githubRepoUrl).toBe('https://github.com/facebook/react');
  });
});

describe('durable notification delivery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function fixture(discord = false) {
    const t = convexTest(schema, modules);
    const subscriberId = discord
      ? await t.mutation(internal.subscribers.upsertDiscordGuild, {
          guildId: '123',
          guildName: 'Guild',
        })
      : await seedWorkspace(t);
    async function track(name: string) {
      const packageId = await t.mutation(internal.packages.upsertVersion, {
        name,
        version: '1.0.0',
      });
      await t.mutation(internal.subscriptions.create, {
        subscriberId,
        packageId,
        channelId: 'C123',
        lastNotifiedVersion: '1.0.0',
      });
      return {
        packageId,
        previous: '1.0.0',
        version: '2.0.0',
        checkedAt: Date.now(),
        updateType: 'major' as const,
        slackLine: name,
        discordLine: name.repeat(1100),
      };
    }
    const release = await track('a');
    const rows = () => t.run((ctx) => ctx.db.query('deliveries').collect());
    const subs = () =>
      t.query(internal.subscriptions.getBySubscriber, { subscriberId });
    return { t, release, track, rows, subs };
  }

  it('retries failed Slack posts independently of registry polling', async () => {
    const { t, rows, subs } = await fixture();
    const npm = makeNpmFetch({ a: '2.0.0' });
    let sends = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input.includes('chat.postMessage'))
          return Response.json({ ok: ++sends > 1, error: 'unavailable' });
        return npm(input, init);
      }),
    );
    await t.action(internal.polling.checkForUpdates, {});
    expect((await rows())[0].attempts).toBe(1);
    expect((await subs())[0].lastNotifiedVersion).toBe('1.0.0');
    await t.action(internal.polling.deliverPending, {});
    expect(sends).toBe(1);
    vi.advanceTimersByTime(60000);
    await t.action(internal.polling.deliverPending, {});
    expect(sends).toBe(2);
    expect(await rows()).toEqual([]);
    expect((await subs())[0].lastNotifiedVersion).toBe('2.0.0');
  });

  it('commits once, recovers an expired claim and ignores stale acknowledgements', async () => {
    const { t, release, rows } = await fixture();
    await t.mutation(internal.polling.recordRelease, release);
    await t.mutation(internal.polling.recordRelease, release);
    const first = await t.mutation(internal.polling.claim, {});
    expect(first.items).toHaveLength(1);
    expect((await t.mutation(internal.polling.claim, {})).items).toEqual([]);
    vi.advanceTimersByTime(11 * 60000);
    expect(
      (await t.mutation(internal.polling.claim, {})).items[0].attempts,
    ).toBe(2);
    await t.mutation(internal.polling.settle, {
      items: [{ id: first.items[0]._id, attempt: 1 }],
      sent: true,
    });
    expect(await rows()).toHaveLength(1);
    await t.mutation(internal.subscribers.uninstallSlack, { teamId: TEAM_ID });
    expect(await rows()).toEqual([]);
  });

  it('retries only the unsent Discord batch', async () => {
    const { t, track, release, rows } = await fixture(true);
    vi.stubEnv('DISCORD_BOT_TOKEN', 'test');
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal('fetch', send);
    await t.mutation(internal.polling.recordRelease, release);
    await t.mutation(internal.polling.recordRelease, await track('b'));
    await t.action(internal.polling.deliverPending, {});
    expect(await rows()).toHaveLength(1);
    vi.advanceTimersByTime(60000);
    await t.action(internal.polling.deliverPending, {});
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2][1].body).toContain('b'.repeat(1100));
    expect(await rows()).toEqual([]);
  });

  it('queues every page once and excludes later subscribers', async () => {
    const { t, release, subs, rows } = await fixture();
    const [{ subscriberId, packageId }] = await subs();
    await t.run(async (ctx) => {
      for (let i = 0; i < 105; i++)
        await ctx.db.insert('subscriptions', {
          subscriberId,
          packageId,
          userId: 'U' + i,
          subscriptionDate: Date.now(),
          lastNotifiedVersion: '1.0.0',
        });
    });
    vi.setSystemTime(Date.now() + 1000);
    await t.mutation(internal.polling.recordRelease, release);
    vi.setSystemTime(Date.now() + 1000);
    await t.mutation(internal.subscriptions.create, {
      subscriberId,
      packageId,
      userId: 'UZZ',
      lastNotifiedVersion: '1.0.0',
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const pending = await rows();
    expect(pending).toHaveLength(106);
    expect(new Set(pending.map((row) => row.subscriptionId)).size).toBe(106);
  });

  it('reports confirmed failures once per attempt and clears recovered deliveries', async () => {
    const { t, release } = await fixture();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    await t.mutation(internal.polling.recordRelease, release);
    const report = () => t.query(internal.polling.failingDeliveries, {});
    for (let attempt = 1; attempt <= 4; attempt++) {
      const [item] = (await t.mutation(internal.polling.claim, {})).items;
      const receipt = {
        items: [{ id: item._id, attempt }],
        sent: attempt === 4,
      };
      await t.mutation(internal.polling.settle, receipt);
      await t.mutation(internal.polling.settle, receipt);
      if (attempt === 3) {
        expect((await report()).items).toEqual([
          {
            id: item._id,
            failures: 3,
            lastFailedAt: Date.now(),
            dueAt: Date.now() + 240000,
          },
        ]);
        await t.action(internal.polling.reportFailures, {});
        expect(console.error).toHaveBeenCalledWith('delivery_backlog', {
          count: 1,
          truncated: false,
          highestFailures: 3,
        });
      } else expect((await report()).items).toEqual([]);
      vi.advanceTimersByTime(3600000);
    }
    expect(
      vi
        .mocked(console.error)
        .mock.calls.filter(([name]) => name === 'delivery_repeated_failure'),
    ).toHaveLength(1);
    expect(info).toHaveBeenCalledWith(
      'delivery_recovered',
      expect.objectContaining({ failures: 3 }),
    );
  });

  it('drops queued notifications when a subscription is removed', async () => {
    const { t, release, subs, rows } = await fixture();
    await t.mutation(internal.polling.recordRelease, release);
    const [sub] = await subs();
    await t.run((ctx) => ctx.db.delete(sub._id));
    expect((await t.mutation(internal.polling.claim, {})).items).toEqual([]);
    expect(await rows()).toEqual([]);
  });
});
