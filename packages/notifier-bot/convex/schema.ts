import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';
import {
  pendingPackageValidator,
  pendingPackageFields,
} from './releaseCheckState';

export default defineSchema({
  packages: defineTable({
    name: v.string(),
    currentVersion: v.string(),
    ecosystem: v.string(),
    lastChecked: v.optional(v.number()),
    githubRepoUrl: v.optional(v.string()),
    // ETag of the last registry manifest response, sent as If-None-Match on
    // the next poll so unchanged packages cost a 304 instead of a full body.
    etag: v.optional(v.string()),
  })
    .index('by_name', ['name'])
    .index('by_last_checked', ['lastChecked']),

  subscribers: defineTable({
    type: v.string(), // "slack" | "discord"
    identifier: v.string(), // Slack team_id
    active: v.boolean(),
    installedAt: v.optional(v.number()),
    missingSince: v.optional(v.number()),
  })
    .index('by_identifier', ['identifier'])
    .index('by_type', ['type']),

  discordSubscriberDetails: defineTable({
    subscriberId: v.id('subscribers'),
    guildId: v.string(),
    guildName: v.string(),
  }).index('by_subscriber', ['subscriberId']),

  slackSubscriberDetails: defineTable({
    subscriberId: v.id('subscribers'),
    accessToken: v.string(),
    botUserId: v.string(),
    teamId: v.string(),
    teamName: v.string(),
  }).index('by_subscriber', ['subscriberId']),

  pendingReleaseChecks: defineTable({
    subscriberId: v.id('subscribers'),
    channelId: v.string(),
    messageTs: v.string(),
    fullText: v.string(),
    retryCount: v.number(),
    // Legacy fields remain optional until old queued enrichment jobs have drained.
    commentTs: v.optional(v.string()),
    currentReaction: v.optional(v.string()),
    // Deprecated storage for older records; new writes use pendingReleaseCheckPackages.
    packages: v.optional(v.array(pendingPackageValidator)),
  }).index('by_subscriberId', ['subscriberId']),

  pendingReleaseCheckPackages: defineTable({
    checkId: v.id('pendingReleaseChecks'),
    packageIndex: v.number(),
    ...pendingPackageFields,
  }).index('by_check_id_and_package_index', ['checkId', 'packageIndex']),

  deliveries: defineTable({
    subscriberId: v.id('subscribers'),
    subscriptionId: v.id('subscriptions'),
    name: v.string(),
    version: v.string(),
    updateType: v.union(
      v.literal('major'),
      v.literal('minor'),
      v.literal('patch'),
    ),
    slackLine: v.string(),
    discordLine: v.string(),
    attempts: v.number(),
    // Older rows only counted leases. Count confirmed failures separately.
    failures: v.optional(v.number()),
    lastFailedAt: v.optional(v.number()),
    lastFailedAttempt: v.optional(v.number()),
    dueAt: v.number(),
  })
    .index('by_failures', ['failures'])
    .index('by_dueAt', ['dueAt'])
    .index('by_subscriber', ['subscriberId']),

  subscriptions: defineTable({
    packageId: v.id('packages'),
    subscriberId: v.id('subscribers'),
    lastNotifiedVersion: v.string(),
    subscriptionDate: v.number(),
    minUpdateType: v.optional(
      v.union(v.literal('patch'), v.literal('minor'), v.literal('major')),
    ),
    channelId: v.optional(v.string()), // Slack channel ID — set for channel subscriptions
    channelName: v.optional(v.string()), // Human-readable channel name (e.g. frontend)
    userId: v.optional(v.string()), // Slack user ID — set for DM subscriptions (no channelId)
  })
    .index('by_subscriber', ['subscriberId'])
    .index('by_package_subscriber_channel', [
      'packageId',
      'subscriberId',
      'channelId',
    ])
    .index('by_package_subscriber_user', [
      'packageId',
      'subscriberId',
      'userId',
    ]),
});
