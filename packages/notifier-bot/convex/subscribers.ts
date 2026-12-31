import { v } from 'convex/values';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
} from './_generated/server';

export const getByGuildId = internalQuery({
  args: { guildId: v.string() },
  handler: async (ctx, { guildId }) => {
    return await ctx.db
      .query('subscribers')
      .withIndex('by_identifier', (q) => q.eq('identifier', guildId))
      .first();
  },
});

export const getDiscordDetails = internalQuery({
  args: { subscriberId: v.id('subscribers') },
  handler: async (ctx, { subscriberId }) => {
    return await ctx.db
      .query('discordSubscriberDetails')
      .withIndex('by_subscriber', (q) => q.eq('subscriberId', subscriberId))
      .first();
  },
});

export const upsertDiscordGuild = internalMutation({
  args: {
    guildId: v.string(),
    guildName: v.string(),
  },
  handler: async (ctx, { guildId, guildName }) => {
    const existing = await ctx.db
      .query('subscribers')
      .withIndex('by_identifier', (q) => q.eq('identifier', guildId))
      .first();

    if (existing) {
      if (!existing.active) {
        await ctx.db.patch(existing._id, { active: true });
      }

      const details = await ctx.db
        .query('discordSubscriberDetails')
        .withIndex('by_subscriber', (q) => q.eq('subscriberId', existing._id))
        .first();

      if (details) {
        await ctx.db.patch(details._id, { guildName });
      } else {
        await ctx.db.insert('discordSubscriberDetails', {
          subscriberId: existing._id,
          guildId,
          guildName,
        });
      }

      return existing._id;
    }

    const subscriberId = await ctx.db.insert('subscribers', {
      type: 'discord',
      identifier: guildId,
      active: true,
    });

    await ctx.db.insert('discordSubscriberDetails', {
      subscriberId,
      guildId,
      guildName,
    });

    return subscriberId;
  },
});

export const getByTeamId = internalQuery({
  args: { teamId: v.string() },
  handler: async (ctx, { teamId }) => {
    return await ctx.db
      .query('subscribers')
      .withIndex('by_identifier', (q) => q.eq('identifier', teamId))
      .first();
  },
});

export const getById = internalQuery({
  args: { subscriberId: v.id('subscribers') },
  handler: async (ctx, { subscriberId }) => {
    return await ctx.db.get(subscriberId);
  },
});

export const getSlackDetails = internalQuery({
  args: { subscriberId: v.id('subscribers') },
  handler: async (ctx, { subscriberId }) => {
    return await ctx.db
      .query('slackSubscriberDetails')
      .withIndex('by_subscriber', (q) => q.eq('subscriberId', subscriberId))
      .first();
  },
});

export const upsertSlackWorkspace = internalMutation({
  args: {
    accessToken: v.string(),
    botUserId: v.string(),
    teamId: v.string(),
    teamName: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query('subscribers')
      .withIndex('by_identifier', (q) => q.eq('identifier', args.teamId))
      .first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        active: true,
        installedAt: Date.now(),
      });

      const details = await ctx.db
        .query('slackSubscriberDetails')
        .withIndex('by_subscriber', (q) => q.eq('subscriberId', existing._id))
        .first();

      if (details) {
        await ctx.db.patch(details._id, {
          accessToken: args.accessToken,
          botUserId: args.botUserId,
          teamName: args.teamName,
        });
      } else {
        await ctx.db.insert('slackSubscriberDetails', {
          subscriberId: existing._id,
          accessToken: args.accessToken,
          botUserId: args.botUserId,
          teamId: args.teamId,
          teamName: args.teamName,
        });
      }

      return existing._id;
    }

    const subscriberId = await ctx.db.insert('subscribers', {
      type: 'slack',
      installedAt: Date.now(),
      identifier: args.teamId,
      active: true,
    });

    await ctx.db.insert('slackSubscriberDetails', {
      subscriberId,
      accessToken: args.accessToken,
      botUserId: args.botUserId,
      teamId: args.teamId,
      teamName: args.teamName,
    });

    return subscriberId;
  },
});

const slackEventArgs = {
  teamId: v.string(),
  eventTime: v.optional(v.number()),
};
export const setInactive = internalMutation({
  args: slackEventArgs,
  handler: async (ctx, { teamId, eventTime }) => {
    const subscriber = await ctx.db
      .query('subscribers')
      .withIndex('by_identifier', (q) => q.eq('identifier', teamId))
      .first();

    if (
      subscriber?.type === 'slack' &&
      !predatesInstall(subscriber, eventTime)
    ) {
      const details = await ctx.db
        .query('slackSubscriberDetails')
        .withIndex('by_subscriber', (q) => q.eq('subscriberId', subscriber._id))
        .first();
      if (details) await ctx.db.delete(details._id);
      await ctx.db.patch(subscriber._id, { active: false });
    }
  },
});

function predatesInstall(sub: Doc<'subscribers'>, eventTime?: number) {
  return (
    eventTime !== undefined &&
    eventTime < Math.floor((sub.installedAt ?? sub._creationTime) / 1000)
  );
}

export const uninstallSlack = internalMutation({
  args: slackEventArgs,
  handler: async (ctx, { teamId, eventTime }) => {
    const sub = await ctx.db
      .query('subscribers')
      .withIndex('by_identifier', (q) => q.eq('identifier', teamId))
      .first();
    if (sub?.type === 'slack' && !predatesInstall(sub, eventTime))
      await removeInstallation(ctx, sub._id);
  },
});

// Detach credentials and identity immediately. Subsequent batches use only
// the old internal ID, so a reinstall can safely create a new installation.
async function removeInstallation(
  ctx: MutationCtx,
  subscriberId: Id<'subscribers'>,
) {
  await ctx.db.delete(subscriberId);
  await cleanRows(ctx, subscriberId);
}

async function cleanRows(ctx: MutationCtx, subscriberId: Id<'subscribers'>) {
  for (const table of [
    'slackSubscriberDetails',
    'discordSubscriberDetails',
    'deliveries',
    'subscriptions',
  ] as const) {
    const rows = await ctx.db
      .query(table)
      .withIndex('by_subscriber', (q) => q.eq('subscriberId', subscriberId))
      .take(100);
    for (const row of rows) await ctx.db.delete(row._id);
    if (rows.length === 100) {
      await ctx.scheduler.runAfter(0, internal.subscribers.finishCleanup, {
        subscriberId,
      });
      return;
    }
  }
  const check = await ctx.db
    .query('pendingReleaseChecks')
    .withIndex('by_subscriberId', (q) => q.eq('subscriberId', subscriberId))
    .first();
  if (check) {
    const items = await ctx.db
      .query('pendingReleaseCheckPackages')
      .withIndex('by_check_id_and_package_index', (q) =>
        q.eq('checkId', check._id),
      )
      .take(100);
    for (const item of items) await ctx.db.delete(item._id);
    if (items.length < 100) await ctx.db.delete(check._id);
    await ctx.scheduler.runAfter(0, internal.subscribers.finishCleanup, {
      subscriberId,
    });
  }
}
export const finishCleanup = internalMutation({
  args: { subscriberId: v.id('subscribers') },
  handler: async (ctx, { subscriberId }) => {
    if (!(await ctx.db.get(subscriberId))) await cleanRows(ctx, subscriberId);
  },
});

export const discordPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: (ctx, { cursor }) =>
    ctx.db
      .query('subscribers')
      .withIndex('by_type', (q) => q.eq('type', 'discord'))
      .paginate({ cursor, numItems: 25 }),
});

export const recordMembership = internalMutation({
  args: {
    subscriberId: v.id('subscribers'),
    present: v.boolean(),
    expectedMissingSince: v.optional(v.number()),
  },
  handler: async (ctx, { subscriberId, present, expectedMissingSince }) => {
    const sub = await ctx.db.get(subscriberId);
    if (sub?.type !== 'discord' || sub.missingSince !== expectedMissingSince)
      return;
    if (present) {
      if (sub.missingSince !== undefined)
        await ctx.db.patch(subscriberId, { missingSince: undefined });
    } else if (sub.missingSince === undefined) {
      await ctx.db.patch(subscriberId, { missingSince: Date.now() });
    } else if (Date.now() - sub.missingSince >= 23 * 60 * 60 * 1000) {
      await removeInstallation(ctx, subscriberId);
    }
  },
});

export const checkDiscordMembership = internalAction({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }): Promise<void> => {
    const appId =
      process.env.DISCORD_APPLICATION_ID ?? process.env.DISCORD_CLIENT_ID;
    const token = process.env.DISCORD_BOT_TOKEN;
    if (!token || !appId) return;
    const get = (path: string) =>
      fetch('https://discord.com/api/v10/' + path, {
        headers: { Authorization: 'Bot ' + token },
      });
    const me = await get('users/@me');
    if (!me.ok || (await me.json()).id !== appId)
      throw new Error('Cannot verify Discord bot identity');
    const result = await ctx.runQuery(internal.subscribers.discordPage, {
      cursor,
    });
    for (const sub of result.page) {
      if (!/^\d+$/.test(sub.identifier)) continue;
      const response = await get('guilds/' + sub.identifier).catch(() => null);
      if (!response) continue;
      const data = await response.json().catch(() => null);
      if (!data) continue;
      const present = response.ok && data.id === sub.identifier;
      const absent =
        (response.status === 403 && data.code === 50001) ||
        (response.status === 404 && data.code === 10004);
      if (present || absent)
        await ctx.runMutation(internal.subscribers.recordMembership, {
          subscriberId: sub._id,
          present,
          expectedMissingSince: sub.missingSince,
        });
    }
    if (!result.isDone)
      await ctx.scheduler.runAfter(
        5000,
        internal.subscribers.checkDiscordMembership,
        { cursor: result.continueCursor },
      );
  },
});
