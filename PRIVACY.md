# Privacy Policy

**Last updated December 31, 2026**

PatchPulse checks public npm package versions and sends alerts to Slack workspaces and Discord servers.

## What we use

- Slack workspace IDs and names, bot user IDs and access tokens let us identify installations and send messages. A short-lived browser cookie checks that the same browser starts and completes Slack installation.
- Discord server IDs and names identify installations. We use the bot account to check server membership and send alerts.
- We process commands and user IDs to handle requests. Subscriptions store package names, notification thresholds, version information and destination channel IDs, channel names or Slack user IDs for direct messages.

## Storage and services

We store installation and subscription records in [Convex](https://convex.dev). We request public package and release information from npm and GitHub. We send notifications through Slack and Discord. We do not collect workspace or server chat histories or sell your data.

## Removal

Uninstall PatchPulse in Slack. When Slack sends its uninstall event, we remove the workspace and credentials and delete associated subscriptions and queued records in batches. Revoking a bot token disables notifications and removes credentials. It does not by itself delete subscriptions.

Remove the bot from your Discord server. We check membership daily and remove server records after two checks at least 23 hours apart confirm lost access. API outages can delay cleanup.

Public package metadata can remain without a link to your workspace or server. Removing an installation does not erase messages already delivered to Slack or Discord.

## Contact

For privacy questions or manual deletion, including earlier uninstalls, [open a GitHub issue](https://github.com/barrymichaeldoyle/patch-pulse/issues). Do not post credentials or private identifiers in a public issue.
