import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { CONFIG_FILENAMES, PACKAGE_MANAGERS } from '../constant';
import { type PackageManager } from '../types';

export interface PatchPulseConfig {
  skip?: string[];
  ignorePaths?: string[];
  includePaths?: string[];
  packageManager?: PackageManager;
  interactive?: boolean;
  ignorePeerDeps?: boolean;
  /**
   * Minimum age (in minutes) a published version must have before it is
   * reported as an update. `0` disables the gate. When unset, the package
   * manager's own setting is mirrored.
   */
  minimumReleaseAge?: number;
  /** Packages exempt from the release age gate. Merged with the package manager's list. */
  minimumReleaseAgeExclude?: string[];
}

/**
 * Get the config from the config file and merged with the CLI config
 * @param argv - The command line arguments
 * @returns The merged configuration
 */
export function getConfig({
  argv = process.argv.slice(2),
  cwd = process.cwd(),
}: {
  argv?: string[];
  cwd?: string;
} = {}) {
  const fileConfig = readConfigFile(cwd);
  const cliConfig = parseCliConfig(argv);
  return mergeConfigs(fileConfig, cliConfig);
}

/**
 * Reads configuration from patchpulse.config.json file
 * @param cwd - The current working directory
 * @returns The configuration from the file
 */
export function readConfigFile(
  cwd: string = process.cwd(),
): PatchPulseConfig | null {
  for (const filename of CONFIG_FILENAMES) {
    const configPath = join(cwd, filename);
    if (existsSync(configPath)) {
      try {
        const content = readFileSync(configPath, 'utf-8');
        const config = JSON.parse(content);
        return validateConfig(config);
      } catch (error) {
        console.warn(`Warning: Could not parse ${filename}: ${error}`);
        return null;
      }
    }
  }
  return null;
}

/**
 * Parses CLI arguments for configuration options
 * @param args - The command line arguments
 * @returns The parsed configuration
 */
export function parseCliConfig(args: string[]): PatchPulseConfig {
  const config: PatchPulseConfig = {};

  // Parse skip argument
  const skipIndex = args.indexOf('--skip');
  const shortSkipIndex = args.indexOf('-s');
  const skipArgIndex = skipIndex !== -1 ? skipIndex : shortSkipIndex;

  if (skipArgIndex !== -1 && skipArgIndex + 1 < args.length) {
    const skipValue = args[skipArgIndex + 1];
    if (!skipValue.startsWith('-')) {
      config.skip = skipValue
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }

  // Parse package manager argument
  const packageManagerIndex = args.indexOf('--package-manager');
  if (packageManagerIndex !== -1 && packageManagerIndex + 1 < args.length) {
    const packageManagerValue = args[packageManagerIndex + 1];
    if (!packageManagerValue.startsWith('-')) {
      const typeSafePackageManager = packageManagerValue as PackageManager;
      if (PACKAGE_MANAGERS.includes(typeSafePackageManager)) {
        config.packageManager = typeSafePackageManager;
      }
    }
  }

  // Parse interactive flag
  if (args.includes('--interactive') || args.includes('-i')) {
    config.interactive = true;
  }
  if (args.includes('--no-interactive')) {
    config.interactive = false;
  }

  // Parse ignorePeerDeps flag
  if (args.includes('--no-peer-deps')) {
    config.ignorePeerDeps = true;
  }

  // Parse minimum release age (minutes)
  const minimumReleaseAgeIndex = args.indexOf('--minimum-release-age');
  if (
    minimumReleaseAgeIndex !== -1 &&
    minimumReleaseAgeIndex + 1 < args.length
  ) {
    const value = Number(args[minimumReleaseAgeIndex + 1]);
    if (Number.isFinite(value) && value >= 0) {
      config.minimumReleaseAge = value;
    }
  }
  if (args.includes('--no-minimum-release-age')) {
    config.minimumReleaseAge = 0;
  }

  return config;
}

/**
 * Merges file config and CLI config, combining skip arrays from both sources
 * @param fileConfig - The configuration from the file
 * @param cliConfig - The configuration from the CLI
 * @returns The merged configuration
 */
export function mergeConfigs(
  fileConfig: PatchPulseConfig | null,
  cliConfig: PatchPulseConfig,
): PatchPulseConfig {
  const merged: PatchPulseConfig = {
    skip: [],
    ignorePaths: [],
    includePaths: [],
    interactive: false,
  };

  // Add file config values
  if (fileConfig?.skip) {
    merged.skip!.push(...fileConfig.skip);
  }

  if (fileConfig?.ignorePaths) {
    merged.ignorePaths!.push(...fileConfig.ignorePaths);
  }

  if (fileConfig?.includePaths) {
    merged.includePaths!.push(...fileConfig.includePaths);
  }

  // Add CLI config values (merge instead of override)
  if (cliConfig.skip) {
    merged.skip!.push(...cliConfig.skip);
  }

  if (cliConfig.ignorePaths) {
    merged.ignorePaths!.push(...cliConfig.ignorePaths);
  }

  if (cliConfig.includePaths) {
    merged.includePaths!.push(...cliConfig.includePaths);
  }

  // Remove duplicates while preserving order
  merged.skip = [...new Set(merged.skip!)];
  merged.ignorePaths = [...new Set(merged.ignorePaths!)];
  merged.includePaths = [...new Set(merged.includePaths!)];

  // Handle packageManager (CLI takes precedence)
  if (cliConfig.packageManager) {
    merged.packageManager = cliConfig.packageManager;
  } else if (fileConfig?.packageManager) {
    merged.packageManager = fileConfig.packageManager;
  }

  // Handle interactive (CLI takes precedence)
  if (cliConfig.interactive !== undefined) {
    merged.interactive = cliConfig.interactive;
  } else if (fileConfig?.interactive !== undefined) {
    merged.interactive = fileConfig.interactive;
  }

  // Handle ignorePeerDeps (CLI takes precedence)
  if (cliConfig.ignorePeerDeps !== undefined) {
    merged.ignorePeerDeps = cliConfig.ignorePeerDeps;
  } else if (fileConfig?.ignorePeerDeps !== undefined) {
    merged.ignorePeerDeps = fileConfig.ignorePeerDeps;
  }

  // Handle minimumReleaseAge (CLI takes precedence)
  if (cliConfig.minimumReleaseAge !== undefined) {
    merged.minimumReleaseAge = cliConfig.minimumReleaseAge;
  } else if (fileConfig?.minimumReleaseAge !== undefined) {
    merged.minimumReleaseAge = fileConfig.minimumReleaseAge;
  }

  if (
    fileConfig?.minimumReleaseAgeExclude ||
    cliConfig.minimumReleaseAgeExclude
  ) {
    merged.minimumReleaseAgeExclude = [
      ...new Set([
        ...(fileConfig?.minimumReleaseAgeExclude ?? []),
        ...(cliConfig.minimumReleaseAgeExclude ?? []),
      ]),
    ];
  }

  return merged;
}

/**
 * Validates configuration object
 * @param config - The configuration to validate
 * @returns The validated configuration
 */
function validateConfig(config: any): PatchPulseConfig {
  const validated: PatchPulseConfig = {};

  if (config.skip && Array.isArray(config.skip)) {
    validated.skip = config.skip.filter(
      (item: any) => typeof item === 'string',
    );
  }

  if (config.ignorePaths && Array.isArray(config.ignorePaths)) {
    validated.ignorePaths = config.ignorePaths.filter(
      (item: any) => typeof item === 'string',
    );
  }

  if (config.includePaths && Array.isArray(config.includePaths)) {
    validated.includePaths = config.includePaths.filter(
      (item: any) => typeof item === 'string',
    );
  }

  if (typeof config.packageManager === 'string') {
    const packageManager = config.packageManager as PackageManager;
    if (PACKAGE_MANAGERS.includes(packageManager)) {
      validated.packageManager = packageManager;
    }
  }

  if (typeof config.interactive === 'boolean') {
    validated.interactive = config.interactive;
  }

  if (typeof config.ignorePeerDeps === 'boolean') {
    validated.ignorePeerDeps = config.ignorePeerDeps;
  }

  if (
    typeof config.minimumReleaseAge === 'number' &&
    Number.isFinite(config.minimumReleaseAge) &&
    config.minimumReleaseAge >= 0
  ) {
    validated.minimumReleaseAge = config.minimumReleaseAge;
  }

  if (
    config.minimumReleaseAgeExclude &&
    Array.isArray(config.minimumReleaseAgeExclude)
  ) {
    validated.minimumReleaseAgeExclude = config.minimumReleaseAgeExclude.filter(
      (item: any) => typeof item === 'string',
    );
  }

  return validated;
}

/**
 * Checks if a package should be skipped based on configuration
 * @param packageName - The name of the package to check
 * @param config - The configuration to use
 * @param version - The version of the package to check
 * @returns True if the package should be skipped, false otherwise
 */
export function shouldSkipPackage({
  packageName,
  config = {},
}: {
  packageName: string;
  config: PatchPulseConfig | undefined;
}): boolean {
  if (!config.skip) {
    return false;
  }

  return config.skip.some((pattern) => {
    return matchesPattern({ value: packageName, pattern });
  });
}

export function shouldIgnorePath({
  path,
  config = {},
}: {
  path: string;
  config: PatchPulseConfig | undefined;
}): boolean {
  if (!config.ignorePaths) {
    return false;
  }

  const normalizedPath = normalizeConfigPath(path);

  return config.ignorePaths.some((pattern) => {
    const normalizedPattern = normalizeConfigPath(pattern);

    if (
      !hasPatternSyntax(normalizedPattern) &&
      (normalizedPath === normalizedPattern ||
        normalizedPath.startsWith(`${normalizedPattern}/`))
    ) {
      return true;
    }

    return matchesPattern({
      value: normalizedPath,
      pattern: normalizedPattern,
    });
  });
}

/**
 * Checks if a path is explicitly included via config, overriding gitignore.
 * ignorePaths still takes priority over includePaths.
 */
export function shouldIncludePath({
  path,
  config = {},
}: {
  path: string;
  config: PatchPulseConfig | undefined;
}): boolean {
  if (!config.includePaths || config.includePaths.length === 0) {
    return false;
  }

  const normalizedPath = normalizeConfigPath(path);

  return config.includePaths.some((pattern) => {
    const normalizedPattern = normalizeConfigPath(pattern);

    if (
      !hasPatternSyntax(normalizedPattern) &&
      (normalizedPath === normalizedPattern ||
        normalizedPath.startsWith(`${normalizedPattern}/`))
    ) {
      return true;
    }

    return matchesPattern({
      value: normalizedPath,
      pattern: normalizedPattern,
    });
  });
}

function normalizeConfigPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

function hasPatternSyntax(pattern: string): boolean {
  return (
    pattern.includes('*') ||
    pattern.includes('?') ||
    /[. +^${}()|[\]]/.test(pattern)
  );
}

export function matchesPattern({
  value,
  pattern,
}: {
  value: string;
  pattern: string;
}): boolean {
  if (pattern.includes('*') || pattern.includes('?')) {
    const regexPattern =
      '^' +
      pattern
        .replace(/([.+^${}()|[\\]])/g, '\\$1')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.') +
      '$';
    const regex = new RegExp(regexPattern);
    return regex.test(value);
  }

  return value === pattern;
}
