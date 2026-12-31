# Notifier Runbook

This document is for debugging common notifier issues.

## Discord App Install Fails

Symptoms:

- `/discord/install` redirects, but the guild is not stored
- Discord OAuth completes, but the success page shows an error

Checks:

- verify `DISCORD_CLIENT_ID`
- verify `DISCORD_APPLICATION_ID`
- verify `DISCORD_BOT_TOKEN`
- inspect logs around [`convex/discord/oauth.ts`](../convex/discord/oauth.ts)

Likely causes:

- missing env vars
- incorrect install link configuration

## Discord Slash Commands Do Not Appear

Symptoms:

- the bot is installed, but `/npmtrack` and `/npmlist` are unavailable in Discord

Checks:

- run `curl -X POST -H "x-patchpulse-secret: $DISCORD_REGISTER_COMMANDS_SECRET" https://grand-yak-92.convex.site/discord/register-commands`
- inspect logs around [`convex/discord/oauth.ts`](../convex/discord/oauth.ts)
- verify `DISCORD_APPLICATION_ID`, `DISCORD_CLIENT_ID`, and `DISCORD_BOT_TOKEN`

Explanation:

- Discord slash commands must be registered before they appear
- global command registration can take some time to propagate

## Discord Interaction Verification Fails

Symptoms:

- Discord marks the interactions endpoint invalid
- slash commands fail immediately

Checks:

- verify `DISCORD_PUBLIC_KEY`
- verify Discord Interactions Endpoint URL points to `/discord/interactions`
- inspect logs around [`convex/discord/commands.ts`](../convex/discord/commands.ts) and [`convex/discord/verify.ts`](../convex/discord/verify.ts)

Likely causes:

- wrong public key
- wrong endpoint URL
- stale deployment

## Slack App Install Fails

Symptoms:

- Slack OAuth callback returns `500`
- install completes in Slack but nothing is stored

Checks:

- verify `SLACK_CLIENT_ID`
- verify `SLACK_CLIENT_SECRET`
- verify `SLACK_REDIRECT_URI`
- verify Slack redirect URL matches the configured callback
- inspect logs around [`convex/slack/oauth.ts`](../convex/slack/oauth.ts)

Likely causes:

- missing env vars
- redirect URL mismatch
- Slack OAuth token exchange failure

## `/npmlist` Hangs Or Appears Stuck

Symptoms:

- Slack only shows the initial ephemeral `Fetching your tracked packages…`
- no follow-up grouped list appears

Checks:

- confirm the scheduled action is running
- inspect logs around [`convex/slack/commands.ts`](../convex/slack/commands.ts)
- verify the workspace exists in `subscribers`
- verify Slack `response_url` follow-up requests are succeeding

Important note:

- `/npmlist` is intentionally designed to avoid live npm fetches
- if it feels slow, the issue is usually in scheduling, logging, or Slack delivery rather than npm lookups

## GitHub Links Missing In `/npmlist`

Symptoms:

- package names link to npm
- versions show as plain text instead of GitHub releases

Checks:

- verify the package row has `githubRepoUrl`
- verify polling has run since the package was added
- verify the npm manifest actually exposes a GitHub repository

Explanation:

- `/npmlist` uses stored metadata only
- GitHub links appear after polling enriches `packages.githubRepoUrl`

## Wrong Slack Channel Used

Symptoms:

- notifications go to the wrong channel
- default-channel subscriptions and explicit channel subscriptions are confused

Checks:

- inspect `slackSubscriberDetails.webhookChannel` and `webhookChannelId`
- inspect `subscriptions.channelId` and `channelName`
- remember that missing `channelId` means “workspace default channel”

## Wrong Discord Channel Used

Symptoms:

- notifications go to a different Discord channel than expected

Checks:

- inspect `subscriptions.channelId` and `channelName`
- remember that Discord has no default channel fallback
- verify the command was run with the intended `channel` option

## `/npmuntrack` Removes Too Much

Expected behavior:

- `/npmuntrack react #frontend` removes only that channel subscription
- `/npmuntrack react` removes all workspace subscriptions for `react`

If this is surprising in practice, it is usually a docs or UX issue rather than a data bug.

## Polling Does Not Send Updates

Checks:

- verify the package exists in `packages`
- verify subscriptions exist for that package
- verify the cron in [`convex/crons.ts`](../convex/crons.ts) is deployed
- inspect logs from [`convex/polling.ts`](../convex/polling.ts)
- verify update threshold filters like `minor` or `major`
- if the subscriber is Discord, inspect bot API errors for missing channel access

## Useful Files

- [`convex/http.ts`](../convex/http.ts)
- [`convex/discord/oauth.ts`](../convex/discord/oauth.ts)
- [`convex/discord/commands.ts`](../convex/discord/commands.ts)
- [`convex/discord/verify.ts`](../convex/discord/verify.ts)
- [`convex/slack/oauth.ts`](../convex/slack/oauth.ts)
- [`convex/slack/commands.ts`](../convex/slack/commands.ts)
- [`convex/slack/events.ts`](../convex/slack/events.ts)
- [`convex/polling.ts`](../convex/polling.ts)
- [`convex/schema.ts`](../convex/schema.ts)
- [`convex/packages.ts`](../convex/packages.ts)
- [`convex/subscriptions.ts`](../convex/subscriptions.ts)

## Installation cleanup

Subscribe the Slack Events endpoint to `app_uninstalled` and `tokens_revoked`. A bot revocation removes the credential and disables sends. For a confirmed historical uninstall, verify the workspace first and run the internal `subscribers:uninstallSlack` mutation with its `teamId`. An inactive flag alone does not prove uninstall.

The daily Discord job verifies the bot identity before querying guilds. Two missing-access or unknown-guild responses at least 23 hours apart trigger cleanup. Check the configured application ID and bot token if identity verification fails. Channel permission errors do not trigger deletion.

## Repeated notification failures

Search Convex logs for `delivery_repeated_failure` when a delivery reaches three confirmed failures. Each hour, `delivery_backlog` reports the number still pending and the highest failure count. A truncated report means more than 50 rows. A successful retry emits `delivery_recovered`. Unsubscribed or superseded deliveries can disappear without a recovery event.

From `packages/notifier-bot`, run `pnpm exec convex run --prod polling:failingDeliveries '{}'` for the 50 most frequently failing deliveries. Use the returned internal ID to inspect a row in the Convex dashboard. Times are in Unix milliseconds. The due time can represent an active worker lease. Check bot installation, channel access and provider availability. Retries continue automatically.

The monitor counts failed sends and destination lookups. Expired leases alone do not increment the count. Counting begins at deployment for existing rows. These events stay in Convex logs unless a log integration forwards them.
