import {
  getDependencyStatus,
  isVersionOutdated,
  getUpdateType,
  getNpmLatestVersion,
  fetchNpmPackageManifestConditional,
  type UpdateType,
  type NpmPackageManifestFetchResult,
} from '@patch-pulse/shared';
import { v, type ObjectType } from 'convex/values';
import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
  type ActionCtx,
} from './_generated/server';
import { internal } from './_generated/api';
import type { Doc } from './_generated/dataModel';
import { fetchGitHubRepoUrl } from './slack/links';
import { formatUpdateLine } from './slack/format';
import { formatUpdateLine as formatDiscordUpdateLine } from './discord/format';
import { chatPostMessage, conversationsFindByName } from './slack/api';
import { sendChannelMessage } from './discord/api';

const UPDATE_TYPE_RANK: Record<UpdateType, number> = {
  patch: 0,
  minor: 1,
  major: 2,
};
const PACKAGE_CHECK_BATCH_SIZE = 100;

function meetsThreshold(
  updateType: UpdateType,
  minUpdateType: UpdateType,
): boolean {
  return UPDATE_TYPE_RANK[updateType] >= UPDATE_TYPE_RANK[minUpdateType];
}

export const checkForUpdates = internalAction({
  args: {},
  handler: async (ctx) => {
    const runStartedAt = Date.now() + 1;

    while (true) {
      const packages = await ctx.runQuery(internal.packages.getDueForCheck, {
        beforeTs: runStartedAt,
        limit: PACKAGE_CHECK_BATCH_SIZE,
      });
      if (packages.length === 0) break;

      for (const pkg of packages) {
        let fetched: NpmPackageManifestFetchResult;

        try {
          fetched = await fetchNpmPackageManifestConditional(pkg.name, {
            userAgent: 'patch-pulse-notifier-bot',
            etag: pkg.etag,
          });
        } catch {
          console.error(`failed to fetch npm data for ${pkg.name}`);
          await ctx.runMutation(internal.packages.touchLastChecked, {
            packageId: pkg._id,
            checkedAt: runStartedAt,
          });
          continue;
        }

        if (fetched.status === 'not-modified') {
          // Registry confirmed nothing changed since the stored ETag.
          await ctx.runMutation(internal.packages.touchLastChecked, {
            packageId: pkg._id,
            checkedAt: runStartedAt,
          });
          continue;
        }

        const { manifest, etag } = fetched;
        const version = getNpmLatestVersion(manifest);
        if (!version) {
          await ctx.runMutation(internal.packages.touchLastChecked, {
            packageId: pkg._id,
            checkedAt: runStartedAt,
            etag,
          });
          continue;
        }

        const { status } = getDependencyStatus({
          packageName: pkg.name,
          currentVersion: pkg.currentVersion,
          latestVersion: version,
        });

        if (status === 'update-available') {
          const updateType = getUpdateType({
            current: pkg.currentVersion,
            latest: version,
          });
          // The polled manifest is abbreviated and never includes `repository`.
          const githubRepoUrl =
            (await fetchGitHubRepoUrl(pkg.name)) ?? pkg.githubRepoUrl;
          const line = formatUpdateLine(
            pkg.name,
            pkg.currentVersion,
            version,
            updateType,
            manifest,
            githubRepoUrl,
          );
          const discordLine = formatDiscordUpdateLine(
            pkg.name,
            pkg.currentVersion,
            version,
            updateType,
            manifest,
            githubRepoUrl,
          );

          await ctx.runMutation(internal.polling.recordRelease, {
            packageId: pkg._id,
            previous: pkg.currentVersion,
            version,
            githubRepoUrl,
            checkedAt: runStartedAt,
            etag,
            updateType,
            slackLine: line,
            discordLine,
          });
        } else {
          await ctx.runMutation(internal.packages.touchLastChecked, {
            packageId: pkg._id,
            checkedAt: runStartedAt,
            etag,
          });
        }
      }
    }

    await drain(ctx);
  },
});

const releaseFields = {
  packageId: v.id('packages'),
  version: v.string(),
  updateType: v.union(
    v.literal('major'),
    v.literal('minor'),
    v.literal('patch'),
  ),
  slackLine: v.string(),
  discordLine: v.string(),
};
const pageArgs = {
  ...releaseFields,
  name: v.string(),
  cutoff: v.number(),
  cursor: v.union(v.string(), v.null()),
};
type ReleasePage = ObjectType<typeof pageArgs>;

async function enqueuePage(ctx: MutationCtx, args: ReleasePage) {
  const { packageId, cutoff, cursor, ...release } = args;
  const page = await ctx.db
    .query('subscriptions')
    .withIndex('by_package_subscriber_channel', (q) =>
      q.eq('packageId', packageId),
    )
    .paginate({ cursor, numItems: 100 });
  for (const sub of page.page) {
    if (
      sub._creationTime > cutoff ||
      !meetsThreshold(args.updateType, sub.minUpdateType ?? 'patch') ||
      (!sub.channelId && !sub.userId) ||
      sub.lastNotifiedVersion === args.version
    )
      continue;
    if (!(await ctx.db.get(sub.subscriberId))?.active) continue;
    await ctx.db.insert('deliveries', {
      ...release,
      subscriberId: sub.subscriberId,
      subscriptionId: sub._id,
      attempts: 0,
      dueAt: Date.now(),
    });
  }
  if (!page.isDone)
    await ctx.scheduler.runAfter(0, internal.polling.continueRelease, {
      ...args,
      cursor: page.continueCursor,
    });
}
export const continueRelease = internalMutation({
  args: pageArgs,
  handler: enqueuePage,
});

export const recordRelease = internalMutation({
  args: {
    ...releaseFields,
    previous: v.string(),
    checkedAt: v.number(),
    etag: v.optional(v.string()),
    githubRepoUrl: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { previous, checkedAt, etag, githubRepoUrl, ...release },
  ) => {
    const pkg = await ctx.db.get(release.packageId);
    // A concurrent poll may have already committed this release.
    if (!pkg || pkg.currentVersion !== previous) return;
    await ctx.db.patch(pkg._id, {
      currentVersion: release.version,
      lastChecked: checkedAt,
      etag,
      githubRepoUrl: githubRepoUrl ?? pkg.githubRepoUrl,
    });
    await enqueuePage(ctx, {
      ...release,
      name: pkg.name,
      cutoff: Date.now() + 1,
      cursor: null,
    });
  },
});

const MINUTE = 60_000;
const PAGE_SIZE = 100;
type Claimed = Doc<'deliveries'> & {
  target: string;
  channel: boolean;
  discord: boolean;
};
export const claim = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const due = await ctx.db
      .query('deliveries')
      .withIndex('by_dueAt', (q) => q.lte('dueAt', now))
      .take(PAGE_SIZE);
    const items: Claimed[] = [];
    for (const row of due) {
      const sub = await ctx.db.get(row.subscriptionId);
      const owner = await ctx.db.get(row.subscriberId);
      const target = sub?.channelId ?? sub?.userId;
      if (
        !owner?.active ||
        !sub ||
        !target ||
        !meetsThreshold(row.updateType, sub.minUpdateType ?? 'patch') ||
        (owner.type === 'discord' && !sub.channelId) ||
        !isVersionOutdated({
          current: sub.lastNotifiedVersion,
          latest: row.version,
        })
      ) {
        await ctx.db.delete(row._id);
        continue;
      }
      // Lease beyond the action runtime. A crashed worker needs no manual reset.
      const patch = { attempts: row.attempts + 1, dueAt: now + 11 * MINUTE };
      await ctx.db.patch(row._id, patch);
      items.push({
        ...row,
        ...patch,
        target,
        channel: !!sub.channelId,
        discord: owner.type === 'discord',
      });
    }
    return { items, more: due.length === PAGE_SIZE };
  },
});

const FAILURE_THRESHOLD = 3;
const REPORT_LIMIT = 50;

export const failingDeliveries = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db
      .query('deliveries')
      .withIndex('by_failures', (q) => q.gte('failures', FAILURE_THRESHOLD))
      .order('desc')
      .take(REPORT_LIMIT + 1);
    return {
      truncated: rows.length > REPORT_LIMIT,
      items: rows
        .slice(0, REPORT_LIMIT)
        .map(({ _id, failures, lastFailedAt, dueAt }) => ({
          id: _id,
          failures,
          lastFailedAt,
          dueAt,
        })),
    };
  },
});

export const reportFailures = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const { items, truncated } = await ctx.runQuery(
      internal.polling.failingDeliveries,
      {},
    );
    if (items.length)
      console.error('delivery_backlog', {
        count: items.length,
        truncated,
        highestFailures: items[0].failures,
      });
  },
});

export const settle = internalMutation({
  args: {
    items: v.array(v.object({ id: v.id('deliveries'), attempt: v.number() })),
    sent: v.boolean(),
  },
  handler: async (ctx, { items, sent }) => {
    for (const { id, attempt } of items) {
      const row = await ctx.db.get(id);
      if (!row || row.attempts !== attempt) continue;
      if (row.lastFailedAttempt === attempt) continue;
      if (!sent) {
        const failures = (row.failures ?? 0) + 1;
        const now = Date.now();
        const delay = Math.min(2 ** (attempt - 1), 360);
        await ctx.db.patch(id, {
          dueAt: now + delay * MINUTE,
          failures,
          lastFailedAt: now,
          lastFailedAttempt: attempt,
        });
        if (failures === FAILURE_THRESHOLD)
          console.error('delivery_repeated_failure', {
            deliveryId: id,
            failures,
          });
        continue;
      }
      if ((row.failures ?? 0) >= FAILURE_THRESHOLD)
        console.info('delivery_recovered', {
          deliveryId: id,
          failures: row.failures,
        });
      const sub = await ctx.db.get(row.subscriptionId);
      if (
        sub &&
        isVersionOutdated({
          current: sub.lastNotifiedVersion,
          latest: row.version,
        })
      ) {
        await ctx.db.patch(sub._id, { lastNotifiedVersion: row.version });
      }
      await ctx.db.delete(id);
    }
  },
});

async function sendGroup(ctx: ActionCtx, group: Claimed[]) {
  const { subscriberId, discord, channel, target } = group[0];
  let destination = target;
  let token: string | undefined;
  if (!discord) {
    const details = await ctx.runQuery(internal.subscribers.getSlackDetails, {
      subscriberId,
    });
    if (!details) throw new Error('Slack credentials unavailable');
    token = details.accessToken;
    if (channel && !/^[CGD][A-Z0-9_]+$/i.test(target)) {
      const resolved = await conversationsFindByName(token, target);
      if (!resolved) throw new Error('Channel unavailable');
      destination = resolved.id;
      await ctx.runMutation(internal.subscriptions.fixChannelIds, {
        subscriberId,
        oldChannelId: target,
        newChannelId: destination,
        newChannelName: resolved.name,
      });
    }
  }
  const bold = discord ? '**' : '*';
  const title =
    group.length === 1
      ? group[0].name + ' update'
      : group.length + ' npm package updates';
  const header = '📦 ' + bold + title + bold + '\n\n';
  const limit = discord ? 1900 : 3500;
  while (group.length) {
    let text = header;
    let count = 0;
    for (const item of group) {
      let line = discord ? item.discordLine : item.slackLine;
      if (header.length + line.length > limit)
        line = line.split('\n')[0].slice(0, limit - header.length);
      if (count && text.length + 1 + line.length > limit) break;
      text += (count ? '\n' : '') + line;
      count++;
    }
    if (discord) await sendChannelMessage(destination, text);
    else await chatPostMessage(token!, destination, text);
    await settleBatch(ctx, group.slice(0, count), true);
    group.splice(0, count);
  }
}

async function settleBatch(ctx: ActionCtx, rows: Claimed[], sent: boolean) {
  await ctx.runMutation(internal.polling.settle, {
    items: rows.map((row) => ({ id: row._id, attempt: row.attempts })),
    sent,
  });
}
async function drain(ctx: ActionCtx): Promise<void> {
  const { items, more } = await ctx.runMutation(internal.polling.claim, {});
  const groups = new Map<string, Claimed[]>();
  for (const item of items) {
    const key = JSON.stringify([item.subscriberId, item.channel, item.target]);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    try {
      await sendGroup(ctx, group);
    } catch (error) {
      console.warn('delivery_retry', {
        platform: group[0].discord ? 'discord' : 'slack',
        count: group.length,
        errorType: error instanceof Error ? error.name : 'unknown',
      });
      await settleBatch(ctx, group, false);
    }
  }
  if (more)
    await ctx.scheduler.runAfter(0, internal.polling.deliverPending, {});
}

export const deliverPending = internalAction({ args: {}, handler: drain });
