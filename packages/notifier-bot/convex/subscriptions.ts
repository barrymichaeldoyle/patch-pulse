import { v, type ObjectType } from 'convex/values';
import {
  internalMutation,
  internalQuery,
  type QueryCtx,
} from './_generated/server';

export const getById = internalQuery({
  args: { subscriptionId: v.id('subscriptions') },
  handler: async (ctx, { subscriptionId }) => ctx.db.get(subscriptionId),
});

export const getBySubscriber = internalQuery({
  args: { subscriberId: v.id('subscribers') },
  handler: async (ctx, { subscriberId }) => {
    return await ctx.db
      .query('subscriptions')
      .withIndex('by_subscriber', (q) => q.eq('subscriberId', subscriberId))
      .collect();
  },
});

export const getSubscribersOfPackage = internalQuery({
  args: { packageId: v.id('packages') },
  handler: async (ctx, { packageId }) => {
    return await ctx.db
      .query('subscriptions')
      .withIndex('by_package_subscriber_channel', (q) =>
        q.eq('packageId', packageId),
      )
      .collect();
  },
});

export const getByPackageAndSubscriber = internalQuery({
  args: {
    packageId: v.id('packages'),
    subscriberId: v.id('subscribers'),
  },
  handler: async (ctx, { packageId, subscriberId }) => {
    return await ctx.db
      .query('subscriptions')
      .withIndex('by_package_subscriber_channel', (q) =>
        q.eq('packageId', packageId).eq('subscriberId', subscriberId),
      )
      .collect();
  },
});

const destination = {
  packageId: v.id('packages'),
  subscriberId: v.id('subscribers'),
  channelId: v.optional(v.string()),
  userId: v.optional(v.string()),
};

// Channel identity takes precedence over the person who issued the command.
async function findDestination(
  ctx: QueryCtx,
  {
    packageId,
    subscriberId,
    channelId,
    userId,
  }: ObjectType<typeof destination>,
) {
  if (channelId !== undefined) {
    return ctx.db
      .query('subscriptions')
      .withIndex('by_package_subscriber_channel', (q) =>
        q
          .eq('packageId', packageId)
          .eq('subscriberId', subscriberId)
          .eq('channelId', channelId),
      )
      .first();
  }
  return ctx.db
    .query('subscriptions')
    .withIndex('by_package_subscriber_user', (q) =>
      q
        .eq('packageId', packageId)
        .eq('subscriberId', subscriberId)
        .eq('userId', userId),
    )
    .filter((q) => q.eq(q.field('channelId'), undefined))
    .first();
}

export const exists = internalQuery({
  args: destination,
  handler: findDestination,
});

export const create = internalMutation({
  args: {
    packageId: v.id('packages'),
    subscriberId: v.id('subscribers'),
    lastNotifiedVersion: v.string(),
    minUpdateType: v.optional(
      v.union(v.literal('patch'), v.literal('minor'), v.literal('major')),
    ),
    channelId: v.optional(v.string()),
    channelName: v.optional(v.string()),
    userId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!(await ctx.db.get(args.subscriberId))?.active)
      throw new Error('Subscriber no longer active');
    const existing = await findDestination(ctx, args);
    if (existing) {
      const changed =
        args.minUpdateType !== undefined &&
        (existing.minUpdateType ?? 'patch') !== args.minUpdateType;
      if (changed)
        await ctx.db.patch(existing._id, { minUpdateType: args.minUpdateType });
      return {
        kind: changed ? ('updated' as const) : ('already' as const),
        channelName: existing.channelName,
      };
    }
    await ctx.db.insert('subscriptions', {
      packageId: args.packageId,
      subscriberId: args.subscriberId,
      lastNotifiedVersion: args.lastNotifiedVersion,
      subscriptionDate: Date.now(),
      minUpdateType: args.minUpdateType,
      channelId: args.channelId,
      channelName: args.channelName,
      userId: args.channelId === undefined ? args.userId : undefined,
    });
    return { kind: 'tracked' as const };
  },
});

export const remove = internalMutation({
  args: destination,
  handler: async (ctx, args) => {
    const sub = await findDestination(ctx, args);
    if (sub) await ctx.db.delete(sub._id);
  },
});

export const moveToChannel = internalMutation({
  args: {
    subscriberId: v.id('subscribers'),
    subscriptionId: v.id('subscriptions'),
    channelId: v.string(),
    channelName: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { subscriberId, subscriptionId, channelId, channelName },
  ) => {
    const sub = await ctx.db.get(subscriptionId);
    if (!sub || sub.subscriberId !== subscriberId) return;
    const existing = await findDestination(ctx, {
      packageId: sub.packageId,
      subscriberId,
      channelId,
    });
    if (existing && existing._id !== subscriptionId) {
      // Keep the destination's filter and delivery history.
      await ctx.db.delete(subscriptionId);
      return;
    }
    await ctx.db.patch(subscriptionId, {
      channelId,
      channelName,
      userId: undefined,
    });
  },
});

export const updateLastNotifiedVersion = internalMutation({
  args: {
    subscriptionId: v.id('subscriptions'),
    version: v.string(),
  },
  handler: async (ctx, { subscriptionId, version }) => {
    await ctx.db.patch(subscriptionId, { lastNotifiedVersion: version });
  },
});

export const updateMinUpdateType = internalMutation({
  args: {
    subscriptionId: v.id('subscriptions'),
    minUpdateType: v.union(
      v.literal('patch'),
      v.literal('minor'),
      v.literal('major'),
    ),
  },
  handler: async (ctx, { subscriptionId, minUpdateType }) => {
    await ctx.db.patch(subscriptionId, { minUpdateType });
  },
});

export const updateChannelName = internalMutation({
  args: {
    subscriptionId: v.id('subscriptions'),
    channelName: v.string(),
  },
  handler: async (ctx, { subscriptionId, channelName }) => {
    await ctx.db.patch(subscriptionId, { channelName });
  },
});

/** Fixes subscriptions where channelId was stored as a channel name instead of a Slack channel ID. */
export const fixChannelIds = internalMutation({
  args: {
    subscriberId: v.id('subscribers'),
    oldChannelId: v.string(),
    newChannelId: v.string(),
    newChannelName: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { subscriberId, oldChannelId, newChannelId, newChannelName },
  ) => {
    const subs = await ctx.db
      .query('subscriptions')
      .withIndex('by_subscriber', (q) => q.eq('subscriberId', subscriberId))
      .collect();
    for (const sub of subs) {
      if (sub.channelId === oldChannelId) {
        const existing = await findDestination(ctx, {
          packageId: sub.packageId,
          subscriberId,
          channelId: newChannelId,
        });
        if (existing && existing._id !== sub._id) {
          await ctx.db.delete(sub._id);
          continue;
        }
        await ctx.db.patch(sub._id, {
          channelId: newChannelId,
          ...(newChannelName !== undefined
            ? { channelName: newChannelName }
            : {}),
        });
      }
    }
  },
});
