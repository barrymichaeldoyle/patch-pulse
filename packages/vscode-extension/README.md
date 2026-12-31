# Patch Pulse for VS Code

See dependency updates beside version strings in a visible `package.json`. Hover a dependency for release notes and click **Update to …** to change that version. The edit is undoable. Save and run your package manager when you are ready to update the lockfile.

## Commands

- **Patch Pulse: Check Package Versions** checks visible manifests using cached public versions when available.
- **Patch Pulse: Refresh Package Versions** clears the cache and checks again.

## Settings

| Setting                     | Default | Effect                                                       |
| --------------------------- | ------- | ------------------------------------------------------------ |
| `patchPulse.enabled`        | `true`  | Toggle checks, hovers and decorations                        |
| `patchPulse.checkOnOpen`    | `true`  | Check when a manifest becomes visible                        |
| `patchPulse.updateInterval` | `3600`  | Seconds between checks. Set to 0 to disable periodic refresh |

## Privacy and limitations

Requires a trusted workspace and VS Code 1.96.2 or later. Checks send package names to the configured npm registry. The extension reads the workspace and user `.npmrc`. Hovering a public package can request repository metadata from npm and release notes from GitHub. Custom registries skip those public lookups.

Only simple full versions with supported range prefixes offer automatic edits. Review complex ranges, aliases, workspace dependencies and catalogs manually. The editor checks the latest registry tag. Use the CLI for minimum-release-age policies.
