import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { internal } from './_generated/api';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');

const TEAM_ID = 'T_TEST';
const RESPONSE_URL = 'https://example.com/slack/response';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createFetchMock(
  responseMessages: string[],
  options?: {
    npmVersions?: Record<string, string>;
    npmRepositories?: Record<string, string | null>;
    postedMessages?: Array<{ channel: string; text: string }>;
    publishedViews?: Array<{ userId: string; blocks: unknown[] }>;
    channelNames?: Record<string, string>;
    channelIdsByName?: Record<string, string>;
    conversationsListError?: string;
    githubReleaseUrlsByTag?: Record<string, string>;
  },
) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (url.startsWith('https://registry.npmjs.org/')) {
      const [encodedName, versionTag] = url
        .replace('https://registry.npmjs.org/', '')
        .split('/');
      const packageName = decodeURIComponent(encodedName);
      const version = options?.npmVersions?.[packageName] ?? '19.0.0';
      if (options?.npmVersions && !(packageName in options.npmVersions)) {
        return jsonResponse({ error: 'not_found' }, 404);
      }

      const repository = options?.npmRepositories?.[packageName];
      if (versionTag) {
        return jsonResponse({ version, ...(repository ? { repository } : {}) });
      }
      // Like the real registry, abbreviated manifests omit `repository`.
      return jsonResponse({
        'dist-tags': { latest: version },
        versions: { [version]: {} },
      });
    }

    if (url.startsWith('https://api.github.com/repos/')) {
      const match = url.match(/\/releases\/tags\/([^/?#]+)$/);
      const tag = match ? decodeURIComponent(match[1]) : '';
      const htmlUrl = tag ? options?.githubReleaseUrlsByTag?.[tag] : undefined;
      if (!htmlUrl) {
        return jsonResponse({ message: 'Not Found' }, 404);
      }
      return jsonResponse({ html_url: htmlUrl });
    }

    if (url === 'https://slack.com/api/chat.postMessage') {
      const raw = typeof init?.body === 'string' ? init.body : '';
      const body = JSON.parse(raw);
      options?.postedMessages?.push({ channel: body.channel, text: body.text });
      return jsonResponse({ ok: true });
    }

    if (url.startsWith('https://slack.com/api/conversations.info')) {
      const channelId = new URL(url).searchParams.get('channel') ?? '';
      const channelName = options?.channelNames?.[channelId];
      return jsonResponse(
        channelName
          ? { ok: true, channel: { name: channelName } }
          : { ok: false, error: 'channel_not_found' },
      );
    }

    if (url.startsWith('https://slack.com/api/conversations.list')) {
      if (options?.conversationsListError) {
        return jsonResponse({
          ok: false,
          error: options.conversationsListError,
        });
      }
      const channels = Object.entries(options?.channelIdsByName ?? {}).map(
        ([name, id]) => ({ id, name }),
      );
      return jsonResponse({
        ok: true,
        channels,
        response_metadata: { next_cursor: '' },
      });
    }

    if (url === 'https://slack.com/api/views.publish') {
      const raw = typeof init?.body === 'string' ? init.body : '';
      const body = JSON.parse(raw);
      options?.publishedViews?.push({
        userId: body.user_id,
        blocks: body.view.blocks,
      });
      return jsonResponse({ ok: true });
    }

    if (url === RESPONSE_URL) {
      const raw = typeof init?.body === 'string' ? init.body : '';
      responseMessages.push(JSON.parse(raw).text);
      return new Response(null, { status: 200 });
    }

    throw new Error(`Unhandled fetch: ${url}`);
  });
}

async function seedWorkspace(t: ReturnType<typeof convexTest>) {
  return await t.mutation(internal.subscribers.upsertSlackWorkspace, {
    accessToken: 'xoxb-test-token',
    botUserId: 'B_TEST',
    teamId: TEAM_ID,
    teamName: 'Patch Pulse Test',
  });
}

describe('Slack multi-channel subscriptions', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('tracks the same package separately via DM and an explicit channel', async () => {
    const responseMessages: string[] = [];
    vi.stubGlobal('fetch', createFetchMock(responseMessages));

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);

    await t.action(internal.slack.commands.processNpmTrack, {
      packageName: 'react',
      teamId: TEAM_ID,
      responseUrl: RESPONSE_URL,
      minUpdateType: 'patch',
      userId: 'U_ALICE',
    });

    await t.action(internal.slack.commands.processNpmTrack, {
      packageName: 'react',
      teamId: TEAM_ID,
      responseUrl: RESPONSE_URL,
      minUpdateType: 'minor',
      channelId: 'C_FRONTEND',
      channelName: 'frontend',
    });

    // Re-tracking same channel with same threshold → "already tracking"
    await t.action(internal.slack.commands.processNpmTrack, {
      packageName: 'react',
      teamId: TEAM_ID,
      responseUrl: RESPONSE_URL,
      minUpdateType: 'minor',
      channelId: 'C_FRONTEND',
      channelName: 'frontend',
    });

    const subscriptions = await t.query(
      internal.subscriptions.getBySubscriber,
      {
        subscriberId,
      },
    );

    expect(subscriptions).toHaveLength(2);
    expect(
      subscriptions.some(
        (sub) =>
          sub.userId === 'U_ALICE' &&
          sub.minUpdateType === 'patch' &&
          !sub.channelId,
      ),
    ).toBe(true);
    expect(
      subscriptions.some(
        (sub) =>
          sub.channelId === 'C_FRONTEND' &&
          sub.channelName === 'frontend' &&
          sub.minUpdateType === 'minor',
      ),
    ).toBe(true);

    expect(responseMessages).toEqual([
      'Already tracking *<https://www.npmjs.com/package/react|react>* — currently at `19.0.0` in *#frontend* [minor+]',
    ]);
  });

  it('updates threshold in place when re-tracking with a different minUpdateType', async () => {
    const responseMessages: string[] = [];
    vi.stubGlobal('fetch', createFetchMock(responseMessages));

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);

    await t.action(internal.slack.commands.processNpmTrack, {
      packageName: 'react',
      teamId: TEAM_ID,
      responseUrl: RESPONSE_URL,
      minUpdateType: 'patch',
      channelId: 'C_FRONTEND',
      channelName: 'frontend',
    });

    await t.action(internal.slack.commands.processNpmTrack, {
      packageName: 'react',
      teamId: TEAM_ID,
      responseUrl: RESPONSE_URL,
      minUpdateType: 'major',
      channelId: 'C_FRONTEND',
      channelName: 'frontend',
    });

    const subscriptions = await t.query(
      internal.subscriptions.getBySubscriber,
      { subscriberId },
    );
    expect(subscriptions).toHaveLength(1);
    expect(subscriptions[0].minUpdateType).toBe('major');
    expect(responseMessages[0]).toContain(
      'Updated: now tracking *<https://www.npmjs.com/package/react|react>*',
    );
    expect(responseMessages[0]).toContain('[major only]');
  });

  it('normalizes mixed-case package names when tracking', async () => {
    const responseMessages: string[] = [];
    vi.stubGlobal(
      'fetch',
      createFetchMock(responseMessages, {
        npmVersions: { convex: '1.35.1' },
      }),
    );

    const t = convexTest(schema, modules);
    await seedWorkspace(t);

    await t.action(internal.slack.commands.processNpmTrack, {
      packageName: 'Convex',
      teamId: TEAM_ID,
      responseUrl: RESPONSE_URL,
      minUpdateType: 'patch',
      userId: 'U_ALICE',
    });

    const pkg = await t.query(internal.packages.getByName, { name: 'convex' });

    expect(pkg?.name).toBe('convex');
    expect(pkg?.currentVersion).toBe('1.35.1');
    expect(responseMessages).toEqual([]);
  });

  it("untracking without a channel removes only the user's DM subscription, not channel subscriptions", async () => {
    vi.stubGlobal('fetch', createFetchMock([]));

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);
    const packageId = await t.mutation(internal.packages.upsertVersion, {
      name: 'react',
      version: '19.0.0',
      ecosystem: 'npm',
      githubRepoUrl: 'https://github.com/facebook/react',
    });

    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '19.0.0',
      minUpdateType: 'patch',
      userId: 'U_ALICE',
    });

    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '19.0.0',
      minUpdateType: 'major',
      channelId: 'C_FRONTEND',
      channelName: 'frontend',
    });

    await t.action(internal.slack.commands.processNpmUntrack, {
      packageName: 'react',
      teamId: TEAM_ID,
      responseUrl: RESPONSE_URL,
      userId: 'U_ALICE',
    });

    const subscriptions = await t.query(
      internal.subscriptions.getByPackageAndSubscriber,
      {
        packageId,
        subscriberId,
      },
    );

    // Only Alice's DM subscription is removed; the channel subscription remains
    expect(subscriptions).toHaveLength(1);
    expect(subscriptions[0].channelId).toBe('C_FRONTEND');
  });

  it('normalizes mixed-case package names when untracking', async () => {
    const responseMessages: string[] = [];
    vi.stubGlobal('fetch', createFetchMock(responseMessages));

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);
    const packageId = await t.mutation(internal.packages.upsertVersion, {
      name: 'convex',
      version: '1.35.1',
      ecosystem: 'npm',
    });

    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '1.35.1',
      minUpdateType: 'patch',
      userId: 'U_ALICE',
    });

    await t.action(internal.slack.commands.processNpmUntrack, {
      packageName: 'Convex',
      teamId: TEAM_ID,
      responseUrl: RESPONSE_URL,
      userId: 'U_ALICE',
    });

    const subscriptions = await t.query(
      internal.subscriptions.getByPackageAndSubscriber,
      {
        packageId,
        subscriberId,
      },
    );

    expect(subscriptions).toHaveLength(0);
  });

  it('batches bulk tracking into one channel confirmation message', async () => {
    const responseMessages: string[] = [];
    const postedMessages: Array<{ channel: string; text: string }> = [];
    vi.stubGlobal(
      'fetch',
      createFetchMock(responseMessages, {
        postedMessages,
        npmVersions: {
          tsx: '4.21.0',
          oxlint: '1.59.0',
          vitest: '4.1.4',
        },
      }),
    );

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);

    await t.action(internal.slack.commands.processBulkNpmTrack, {
      packageNames: ['tsx', 'oxlint', 'vitest'],
      teamId: TEAM_ID,
      responseUrl: RESPONSE_URL,
      minUpdateType: 'patch',
      channelId: 'C_RELEASES',
      channelName: 'new-releases',
      userId: 'U_ALICE',
    });

    const subscriptions = await t.query(
      internal.subscriptions.getBySubscriber,
      {
        subscriberId,
      },
    );

    expect(subscriptions).toHaveLength(3);
    expect(postedMessages).toHaveLength(1);
    expect(postedMessages[0].channel).toBe('C_RELEASES');
    expect(postedMessages[0].text).toContain(
      '<@U_ALICE> processed *3* package requests in this channel:',
    );
    expect(postedMessages[0].text).toContain(
      '• *<https://www.npmjs.com/package/tsx|tsx>* — current version `4.21.0`',
    );
    expect(postedMessages[0].text).toContain(
      '• *<https://www.npmjs.com/package/oxlint|oxlint>* — current version `1.59.0`',
    );
    expect(postedMessages[0].text).toContain(
      '• *<https://www.npmjs.com/package/vitest|vitest>* — current version `4.1.4`',
    );
    expect(responseMessages).toEqual([]);
  });

  it('links the tracked current version to the exact GitHub release tag when available', async () => {
    const postedMessages: Array<{ channel: string; text: string }> = [];
    vi.stubGlobal(
      'fetch',
      createFetchMock([], {
        postedMessages,
        npmVersions: { react: '19.0.0' },
        npmRepositories: { react: 'github:facebook/react' },
        githubReleaseUrlsByTag: {
          'v19.0.0': 'https://github.com/facebook/react/releases/tag/v19.0.0',
        },
      }),
    );

    const t = convexTest(schema, modules);
    await seedWorkspace(t);

    await t.action(internal.slack.commands.processNpmTrack, {
      packageName: 'react',
      teamId: TEAM_ID,
      minUpdateType: 'patch',
      userId: 'U_ALICE',
    });

    expect(postedMessages).toHaveLength(1);
    expect(postedMessages[0].text).toContain(
      'current version <https://github.com/facebook/react/releases/tag/v19.0.0|19.0.0>',
    );
  });

  it('falls back to the repo releases page when tracking cannot resolve an exact release tag', async () => {
    const postedMessages: Array<{ channel: string; text: string }> = [];
    vi.stubGlobal(
      'fetch',
      createFetchMock([], {
        postedMessages,
        npmVersions: { react: '19.0.0' },
        npmRepositories: { react: 'github:facebook/react' },
      }),
    );

    const t = convexTest(schema, modules);
    await seedWorkspace(t);

    await t.action(internal.slack.commands.processNpmTrack, {
      packageName: 'react',
      teamId: TEAM_ID,
      minUpdateType: 'patch',
      userId: 'U_ALICE',
    });

    expect(postedMessages).toHaveLength(1);
    expect(postedMessages[0].text).toContain(
      'current version <https://github.com/facebook/react/releases|19.0.0>',
    );
  });

  it('resolves a typed channel name to a Slack channel ID before posting and storing', async () => {
    const responseMessages: string[] = [];
    const postedMessages: Array<{ channel: string; text: string }> = [];
    vi.stubGlobal(
      'fetch',
      createFetchMock(responseMessages, {
        postedMessages,
        npmVersions: { pnpm: '10.33.0' },
        channelIdsByName: { 'new-releases': 'C_RELEASES' },
      }),
    );

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);

    await t.action(internal.slack.commands.processNpmTrack, {
      packageName: 'pnpm',
      teamId: TEAM_ID,
      responseUrl: RESPONSE_URL,
      minUpdateType: 'patch',
      channelName: 'new-releases',
      userId: 'U_ALICE',
    });

    const subscriptions = await t.query(
      internal.subscriptions.getBySubscriber,
      {
        subscriberId,
      },
    );

    expect(subscriptions).toHaveLength(1);
    expect(subscriptions[0].channelId).toBe('C_RELEASES');
    expect(subscriptions[0].channelName).toBe('new-releases');
    expect(postedMessages).toHaveLength(1);
    expect(postedMessages[0].channel).toBe('C_RELEASES');
    expect(postedMessages[0].text).toContain(
      'is now tracking *<https://www.npmjs.com/package/pnpm|pnpm>* in this channel',
    );
    expect(responseMessages).toEqual([]);
  });

  it('returns a helpful message when typed channel lookup is missing Slack scope', async () => {
    const responseMessages: string[] = [];
    const postedMessages: Array<{ channel: string; text: string }> = [];
    vi.stubGlobal(
      'fetch',
      createFetchMock(responseMessages, {
        postedMessages,
        npmVersions: { pnpm: '10.33.0' },
        conversationsListError: 'missing_scope',
      }),
    );

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);

    await t.action(internal.slack.commands.processNpmTrack, {
      packageName: 'pnpm',
      teamId: TEAM_ID,
      responseUrl: RESPONSE_URL,
      minUpdateType: 'patch',
      channelName: 'new-releases',
      userId: 'U_ALICE',
    });

    const subscriptions = await t.query(
      internal.subscriptions.getBySubscriber,
      {
        subscriberId,
      },
    );

    expect(subscriptions).toHaveLength(0);
    expect(postedMessages).toHaveLength(0);
    expect(responseMessages).toHaveLength(1);
    expect(responseMessages[0]).toContain('missing the channel lookup scope');
    expect(responseMessages[0]).toContain('*#new-releases*');
  });

  it('does not crash bulk tracking when typed channel lookup is missing Slack scope', async () => {
    const responseMessages: string[] = [];
    const postedMessages: Array<{ channel: string; text: string }> = [];
    vi.stubGlobal(
      'fetch',
      createFetchMock(responseMessages, {
        postedMessages,
        npmVersions: { tsx: '4.21.0', oxlint: '1.59.0' },
        conversationsListError: 'missing_scope',
      }),
    );

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);

    await t.action(internal.slack.commands.processBulkNpmTrack, {
      packageNames: ['tsx', 'oxlint'],
      teamId: TEAM_ID,
      responseUrl: RESPONSE_URL,
      minUpdateType: 'patch',
      channelName: 'new-releases',
      userId: 'U_ALICE',
    });

    const subscriptions = await t.query(
      internal.subscriptions.getBySubscriber,
      {
        subscriberId,
      },
    );

    expect(subscriptions).toHaveLength(0);
    expect(postedMessages).toHaveLength(0);
    expect(responseMessages).toHaveLength(1);
    expect(responseMessages[0]).toContain('missing the channel lookup scope');
    expect(responseMessages[0]).toContain('*#new-releases*');
  });

  it("lists subscriptions grouped by destination, showing only the invoking user's DM subscriptions", async () => {
    const responseMessages: string[] = [];
    vi.stubGlobal('fetch', createFetchMock(responseMessages));

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);
    const packageId = await t.mutation(internal.packages.upsertVersion, {
      name: 'react',
      version: '19.0.0',
      ecosystem: 'npm',
      githubRepoUrl: 'https://github.com/facebook/react',
    });

    // Alice's DM subscription
    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '19.0.0',
      minUpdateType: 'patch',
      userId: 'U_ALICE',
    });

    // Bob's DM subscription (should NOT appear in Alice's list)
    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '19.0.0',
      minUpdateType: 'patch',
      userId: 'U_BOB',
    });

    // Channel subscription (visible to everyone)
    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '19.0.0',
      minUpdateType: 'minor',
      channelId: 'C_FRONTEND',
      channelName: 'frontend',
    });

    await t.action(internal.slack.commands.processList, {
      teamId: TEAM_ID,
      responseUrl: RESPONSE_URL,
      userId: 'U_ALICE',
    });

    expect(responseMessages).toHaveLength(1);
    // Alice sees 2 subscriptions: her DM + the channel (not Bob's DM)
    expect(responseMessages[0]).toContain(
      '📦 Tracking *1* package across *2* subscriptions:',
    );
    expect(responseMessages[0]).toContain('💬 *Your DMs*');
    expect(responseMessages[0]).toContain('📣 *#frontend*');
    expect(responseMessages[0]).toContain(
      '    • *<https://www.npmjs.com/package/react|react>* — <https://github.com/facebook/react/releases|19.0.0>',
    );
    expect(responseMessages[0]).toContain(
      '    • *<https://www.npmjs.com/package/react|react>* — <https://github.com/facebook/react/releases|19.0.0> [minor+]',
    );
    expect(responseMessages[0]).not.toContain('U_BOB');
    expect(responseMessages[0]).not.toContain('##frontend');
  });

  it('stores github repo metadata during polling so list can use it later', async () => {
    const responseMessages: string[] = [];
    vi.stubGlobal(
      'fetch',
      createFetchMock(responseMessages, {
        npmRepositories: { react: 'github:facebook/react' },
      }),
    );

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
    });

    await t.action(internal.polling.checkForUpdates, {});

    const pkg = await t.query(internal.packages.getByName, { name: 'react' });

    expect(pkg?.githubRepoUrl).toBe('https://github.com/facebook/react');
  });

  it('refreshAppHome heals missing channel names before publishing the home view', async () => {
    const responseMessages: string[] = [];
    const publishedViews: Array<{ userId: string; blocks: unknown[] }> = [];
    vi.stubGlobal(
      'fetch',
      createFetchMock(responseMessages, {
        publishedViews,
        channelNames: { C_FRONTEND: 'frontend' },
      }),
    );

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);
    const packageId = await t.mutation(internal.packages.upsertVersion, {
      name: 'react',
      version: '19.0.0',
      ecosystem: 'npm',
      githubRepoUrl: 'https://github.com/facebook/react',
    });

    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '19.0.0',
      minUpdateType: 'patch',
      channelId: 'C_FRONTEND',
    });

    await t.action(internal.slack.commands.refreshAppHome, {
      teamId: TEAM_ID,
      userId: 'U_ALICE',
    });

    const subscriptions = await t.query(
      internal.subscriptions.getBySubscriber,
      {
        subscriberId,
      },
    );

    expect(subscriptions).toHaveLength(1);
    expect(subscriptions[0].channelName).toBe('frontend');
    expect(publishedViews).toHaveLength(1);
    expect(JSON.stringify(publishedViews[0].blocks)).toContain('#frontend');
    expect(JSON.stringify(publishedViews[0].blocks)).not.toContain(
      'C_FRONTEND',
    );
  });

  it('refreshAppHome falls back to a Slack channel mention when channel name lookup fails', async () => {
    const responseMessages: string[] = [];
    const publishedViews: Array<{ userId: string; blocks: unknown[] }> = [];
    vi.stubGlobal(
      'fetch',
      createFetchMock(responseMessages, {
        publishedViews,
      }),
    );

    const t = convexTest(schema, modules);
    const subscriberId = await seedWorkspace(t);
    const packageId = await t.mutation(internal.packages.upsertVersion, {
      name: 'react',
      version: '19.0.0',
      ecosystem: 'npm',
      githubRepoUrl: 'https://github.com/facebook/react',
    });

    await t.mutation(internal.subscriptions.create, {
      packageId,
      subscriberId,
      lastNotifiedVersion: '19.0.0',
      minUpdateType: 'patch',
      channelId: 'C_FRONTEND',
    });

    await t.action(internal.slack.commands.refreshAppHome, {
      teamId: TEAM_ID,
      userId: 'U_ALICE',
    });

    expect(publishedViews).toHaveLength(1);
    const blocksJson = JSON.stringify(publishedViews[0].blocks);
    expect(blocksJson).toContain('<#C_FRONTEND>');
    expect(blocksJson).not.toContain('"confirm"');
  });
});

it('serializes competing track requests without resetting delivery history', async () => {
  const t = convexTest(schema, modules);
  const subscriberId = await seedWorkspace(t);
  const packageId = await t.mutation(internal.packages.upsertVersion, {
    name: 'react',
    version: '1.0.0',
  });
  const args = {
    subscriberId,
    packageId,
    lastNotifiedVersion: '1.0.0',
    minUpdateType: 'patch' as const,
  };
  for (const target of [{ channelId: 'C1' }, { userId: 'U1' }, {}]) {
    const results = await Promise.all(
      [1, 2].map(() =>
        t.mutation(internal.subscriptions.create, { ...args, ...target }),
      ),
    );
    expect(results.map((r) => r.kind).sort()).toEqual(['already', 'tracked']);
  }
  const updated = await t.mutation(internal.subscriptions.create, {
    ...args,
    channelId: 'C1',
    minUpdateType: 'major',
    lastNotifiedVersion: '2.0.0',
  });
  expect(updated.kind).toBe('updated');
  const list = () =>
    t.query(internal.subscriptions.getBySubscriber, { subscriberId });
  expect(await list()).toHaveLength(3);
  const dm = (await list()).find((s) => s.userId === 'U1')!;
  await t.mutation(internal.subscriptions.moveToChannel, {
    subscriberId,
    subscriptionId: dm._id,
    channelId: 'C1',
  });
  expect(await list()).toHaveLength(2);
  expect((await list()).find((s) => s.channelId === 'C1')).toMatchObject({
    minUpdateType: 'major',
    lastNotifiedVersion: '1.0.0',
  });
});
