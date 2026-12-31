# Notifier Architecture

This package uses Convex as the notifier backend.

## Main Components

### Schema

Defined in [`convex/schema.ts`](../convex/schema.ts).

Primary tables:

- `packages`
- `subscribers`
- `discordSubscriberDetails`
- `slackSubscriberDetails`
- `subscriptions`

## Data Model

### `packages`

Stores one record per tracked package name.

Important fields:

- `name`
- `currentVersion`
- `ecosystem`
- `lastChecked`
- `githubRepoUrl` optional

`githubRepoUrl` is stored so `/npmlist` can render GitHub release links without doing live network fetches.

### `subscribers`

Stores top-level subscriber identities.

This now includes:

- Slack workspaces
- Discord guilds

`subscribers.type` determines which detail table and delivery path apply.

### `discordSubscriberDetails`

Stores Discord-specific connection details:

- guild ID
- guild name

### `slackSubscriberDetails`

Stores Slack-specific connection details:

- bot token
- webhook URL
- default webhook channel name
- default webhook channel ID

### `subscriptions`

Stores channel-aware package subscriptions.

Important fields:

- `packageId`
- `subscriberId`
- `lastNotifiedVersion`
- `minUpdateType`
- `channelId` optional
- `channelName` optional

If `channelId` is missing, the subscription targets the workspace default channel.

### Legacy enrichment tables

`pendingReleaseChecks` and `pendingReleaseCheckPackages` remain in the schema temporarily so jobs queued before delayed enrichment was removed can clean themselves up safely. New notifications never write to these tables.

## Request Flow

### Slack Commands

Defined in:

- [`convex/slack/commands.ts`](../convex/slack/commands.ts)

Pattern:

1. Slack hits an HTTP endpoint.
2. The HTTP handler returns immediately with an ephemeral response.
3. The real work is scheduled via Convex.
4. A follow-up message is posted back to Slack.

This keeps slash commands responsive while still allowing async work.

### Discord Commands

Defined in:

- [`convex/discord/commands.ts`](../convex/discord/commands.ts)
- [`convex/discord/oauth.ts`](../convex/discord/oauth.ts)

Pattern:

1. Discord hits `/discord/interactions`.
2. The HTTP handler verifies the Ed25519 signature.
3. It immediately returns a deferred ephemeral interaction response.
4. The real work is scheduled via Convex.
5. The deferred reply is edited with the final result.

Discord install and command registration also use:

- `GET /discord/install`
- `POST /discord/register-commands`

### Polling

Defined in:

- [`convex/polling.ts`](../convex/polling.ts)
- [`convex/crons.ts`](../convex/crons.ts)

The poller:

1. loads tracked packages
2. fetches npm metadata
3. determines whether an update is available
4. commits the version, GitHub metadata and the first page of pending deliveries in one transaction, scheduling any remaining pages in that transaction
5. groups pending alerts by destination and acknowledges each successful message separately

### Delivery retries

The poller and a one-minute cron claim up to 100 due rows from `deliveries`. Each claim leases the rows for 11 minutes so another worker can recover after a crash. An attempt number prevents an expired worker from acknowledging a newer claim.

Workers check the current subscription, notification threshold and installation before sending. A successful acknowledgment advances the subscription version and deletes the delivered rows together. Failed sends retry after one minute, then double the interval up to six hours. Uninstall cleanup removes pending rows. Alerts superseded by a successful newer notification are discarded.

A provider can accept a message just before the worker crashes. The next worker may deliver that message again. Inspect the attempts and dueAt fields for persistent failures such as missing channel permissions.

## GitHub Link Handling

GitHub metadata is handled during polling:

- the abbreviated npm metadata used for polling has no `repository`, so when a package has a new version polling also fetches its latest version manifest
- if a GitHub repo URL can be derived from `repository`, it is normalized and stored on `packages.githubRepoUrl`
- a failed lookup keeps the previously stored URL
- the outgoing Slack message includes the best release links available at send time
- notifications are not edited or supplemented after they are posted

## Link Strategy

Helper logic lives in:

- [`convex/slack/links.ts`](../convex/slack/links.ts)

Rules:

- package name links to npm
- update notification version links prefer GitHub releases when the manifest indicates GitHub
- `/npmlist` version links use stored `githubRepoUrl`
- if no GitHub metadata is available, `/npmlist` shows plain version text

## Testing

Notifier tests live in:

- [`convex/slack.commands.test.ts`](../convex/slack.commands.test.ts)

Current coverage focuses on:

- multi-channel tracking semantics
- `/npmuntrack` all-channel behavior
- `/npmlist` formatting and link behavior
- GitHub metadata persistence during polling
- final notification delivery without delayed enrichment

Test stack:

- `vitest`
- `convex-test`
- edge-runtime environment

## Documentation Boundaries

Recommended places to update docs:

- user-facing Discord behavior: [`docs/discord.md`](./discord.md)
- user-facing Slack behavior: [`docs/slack.md`](./slack.md)
- internal implementation notes: [`docs/architecture.md`](./architecture.md)
- deployment/configuration: [`docs/deployment.md`](./deployment.md)
- troubleshooting: [`docs/runbook.md`](./runbook.md)
- short package overview: [`README.md`](../README.md)
