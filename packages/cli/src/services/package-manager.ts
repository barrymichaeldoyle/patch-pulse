import { spawn } from 'child_process';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import {
  type DependencySource,
  type PackageManager,
  type UpdateableDependency,
} from '../types';
import { ansi } from '../ui/ansi';
import { withFileLock } from '../utils/fileLock';
import { simpleUpdate } from '@patch-pulse/shared';
import { parseTree, findNodeAtLocation } from 'jsonc-parser';
import { pluralize } from '../utils/pluralize';

interface PackageManagerInfo {
  installArgs: string[];
  lockFiles: string[];
  name: PackageManager;
}

const PACKAGE_MANAGERS: Record<PackageManager, PackageManagerInfo> = {
  npm: {
    installArgs: ['install'],
    lockFiles: ['package-lock.json'],
    name: 'npm',
  },
  pnpm: {
    installArgs: ['install'],
    lockFiles: ['pnpm-lock.yaml'],
    name: 'pnpm',
  },
  bun: {
    installArgs: ['install'],
    lockFiles: ['bun.lock', 'bun.lockb'],
    name: 'bun',
  },
  yarn: {
    installArgs: ['install'],
    lockFiles: ['yarn.lock'],
    name: 'yarn',
  },
};

type RunInstallCommand = (args: {
  command: string;
  cwd: string;
  installArgs: string[];
}) => Promise<void>;

interface DirectDependencyUpdate {
  packageName: string;
  targetVersion: string;
  expected: string;
  category: string;
  packageJsonPath: string;
  projectDisplayName: string;
  projectRelativePath: string;
  section: UpdateableDependency['source']['section'];
}

interface CatalogDependencyUpdate {
  catalogName: string;
  packageName: string;
  targetVersion: string;
  expected: string;
  workspaceManifestPath: string;
}

/**
 * Detects the package manager being used in the current directory
 * @param cwd - The current working directory
 * @returns The detected package manager info or npm as default
 */
export function detectPackageManager(
  cwd: string = process.cwd(),
): PackageManagerInfo {
  const manifest = join(cwd, 'package.json');
  if (existsSync(manifest)) {
    const declared = JSON.parse(readFileSync(manifest, 'utf8')).packageManager;
    const name =
      typeof declared === 'string' ? declared.split('@')[0] : undefined;
    if (name && Object.hasOwn(PACKAGE_MANAGERS, name))
      return PACKAGE_MANAGERS[name as PackageManager];
  }
  for (const [, info] of Object.entries(PACKAGE_MANAGERS)) {
    const hasLockFile = info.lockFiles.some((lockFile) => {
      const lockFilePath = join(cwd, lockFile);
      return existsSync(lockFilePath);
    });

    if (hasLockFile) {
      return info;
    }
  }

  return PACKAGE_MANAGERS.npm;
}

/**
 * Gets package manager info by name
 * @param name - The package manager name
 * @returns The package manager info
 */
export function getPackageManagerInfo(
  name: PackageManager,
): PackageManagerInfo {
  return PACKAGE_MANAGERS[name];
}

function runPackageManagerCommand({
  command,
  cwd,
  installArgs,
}: {
  command: string;
  cwd: string;
  installArgs: string[];
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, installArgs, {
      cwd,
      stdio: 'inherit',
    });

    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Command failed with exit code ${code}`));
      }
    });

    child.on('error', (error) => {
      reject(error);
    });
  });
}

// Only replace a single version whose operator still admits the new version.
export function canUpdateSource(
  source: DependencySource,
  latest?: string,
): boolean {
  return (
    !!latest &&
    simpleUpdate(
      source.sourceType === 'direct'
        ? source.rawVersion
        : source.resolvedVersion,
      latest,
    ) !== undefined
  );
}

/**
 * Updates dependencies based on update type
 * @param dependencies - Array of dependencies to update
 * @param packageManager - The package manager to use
 * @returns Promise that resolves when all updates are complete
 */
export async function updateDependencies({
  cwd,
  dependencies,
  packageManager,
  dryRun = false,
  runInstallCommand = runPackageManagerCommand,
}: {
  cwd: string;
  dependencies: UpdateableDependency[];
  packageManager: PackageManagerInfo;
  dryRun?: boolean;
  runInstallCommand?: RunInstallCommand;
}): Promise<void> {
  dependencies = dependencies.filter((dep) =>
    canUpdateSource(dep.source, dep.latestVersion),
  );
  if (dependencies.length === 0) {
    console.log(ansi.yellow('No dependencies to update'));
    return;
  }

  const dependencyWord = pluralize({
    count: dependencies.length,
    singular: 'dependency',
    plural: 'dependencies',
  });

  console.log(
    ansi.cyan(
      `\n${dryRun ? 'Dry run: would update' : '🔄 Updating'} ${dependencies.length} ${dependencyWord} using ${packageManager.name}...`,
    ),
  );

  logDependencyChanges(dependencies);

  if (dryRun) return;
  const direct = collectDirectUpdates(dependencies);
  const catalogs = collectCatalogUpdates(dependencies);
  const paths = [
    ...new Set([
      ...direct.map((d) => d.packageJsonPath),
      ...catalogs.map((d) => d.workspaceManifestPath),
    ]),
  ].sort();
  // Take locks in a stable order and keep them until install or rollback finishes.
  async function apply(index: number): Promise<void> {
    if (index < paths.length)
      return withFileLock(paths[index], () => apply(index + 1), {
        staleMs: Infinity,
      });
    const edits = paths.map((path) => {
      const before = readFileSync(path, 'utf8');
      const after = path.endsWith('package.json')
        ? editManifest(
            before,
            direct.filter((d) => d.packageJsonPath === path),
          )
        : editCatalog(
            before,
            catalogs.filter((d) => d.workspaceManifestPath === path),
          );
      return { path, before, after };
    });
    const written: typeof edits = [];
    try {
      for (const edit of edits) {
        writeFileSync(edit.path, edit.after);
        written.push(edit);
      }
      await runInstallCommand({
        command: packageManager.name,
        cwd,
        installArgs: packageManager.installArgs,
      });
    } catch (error) {
      for (const { path, before, after } of written.reverse()) {
        try {
          if (readFileSync(path, 'utf8') === after) writeFileSync(path, before);
          else
            console.error(
              'Skipped rollback of independently modified file: ' + path,
            );
        } catch {
          console.error('Could not restore ' + path);
        }
      }
      throw error;
    }
  }
  await apply(0);
  console.log(
    ansi.green(
      `Successfully updated ${dependencies.length} ${dependencyWord}!`,
    ),
  );
}

function logDependencyChanges(dependencies: UpdateableDependency[]): void {
  const groupedDeps = dependencies.reduce(
    (groups, dep) => {
      const category = dep.category || 'Dependencies';
      if (!groups[category]) {
        groups[category] = [];
      }
      groups[category].push(dep);
      return groups;
    },
    {} as Record<string, typeof dependencies>,
  );

  for (const [category, deps] of Object.entries(groupedDeps)) {
    if (deps.length === 0) {
      continue;
    }

    console.log(ansi.gray(`${category}:`));

    for (const dep of deps) {
      const updateTypeColor = {
        major: ansi.yellow,
        minor: ansi.magenta,
        patch: ansi.blue,
      }[dep.updateType];
      const updateTypeLabel = updateTypeColor(`[${dep.updateType}]`);
      const locationLabel =
        dep.source.sourceType === 'catalog'
          ? `catalog:${dep.source.catalogName}`
          : dep.source.projectRelativePath;

      console.log(
        ansi.gray(
          `   ${dep.packageName}: ${dep.currentVersion} → ${dep.latestVersion} ${updateTypeLabel} (${locationLabel})`,
        ),
      );
    }
  }
}

function collectDirectUpdates(
  dependencies: UpdateableDependency[],
): DirectDependencyUpdate[] {
  const updatesByKey = new Map<string, DirectDependencyUpdate>();

  for (const dep of dependencies) {
    if (dep.source.sourceType !== 'direct') {
      continue;
    }

    const key = [
      dep.source.packageJsonPath,
      dep.packageName,
      dep.source.section,
    ].join('::');
    updatesByKey.set(key, {
      category: dep.category,
      packageJsonPath: dep.source.packageJsonPath,
      packageName: dep.packageName,
      projectDisplayName: dep.source.projectDisplayName,
      projectRelativePath: dep.source.projectRelativePath,
      section: dep.source.section,
      expected: dep.source.rawVersion,
      targetVersion: simpleUpdate(dep.source.rawVersion, dep.latestVersion)!,
    });
  }

  return [...updatesByKey.values()];
}

function collectCatalogUpdates(
  dependencies: UpdateableDependency[],
): CatalogDependencyUpdate[] {
  const updatesByKey = new Map<string, CatalogDependencyUpdate>();

  for (const dep of dependencies) {
    if (
      dep.source.sourceType !== 'catalog' ||
      !dep.source.workspaceManifestPath
    ) {
      continue;
    }

    const catalogName = dep.source.catalogName || 'default';
    const key = [
      dep.source.workspaceManifestPath,
      catalogName,
      dep.packageName,
    ].join('::');

    updatesByKey.set(key, {
      catalogName,
      packageName: dep.packageName,
      expected: dep.source.resolvedVersion,
      targetVersion: simpleUpdate(
        dep.source.resolvedVersion,
        dep.latestVersion,
      )!,
      workspaceManifestPath: dep.source.workspaceManifestPath,
    });
  }

  return [...updatesByKey.values()];
}

function editManifest(text: string, updates: DirectDependencyUpdate[]) {
  const root = parseTree(text);
  if (!root) throw new Error('Invalid package.json');
  const edits = updates.map((update) => {
    const node = findNodeAtLocation(root, [update.section, update.packageName]);
    if (!node || node.value !== update.expected)
      throw new Error('Dependency changed during scan: ' + update.packageName);
    return {
      offset: node.offset,
      length: node.length,
      value: JSON.stringify(update.targetVersion),
    };
  });
  for (const { offset, length, value } of edits.sort(
    (a, b) => b.offset - a.offset,
  ))
    text = text.slice(0, offset) + value + text.slice(offset + length);
  return text;
}

function editCatalog(text: string, updates: CatalogDependencyUpdate[]) {
  const lines = text.split('\n');
  for (const update of updates) {
    const index = findCatalogEntryLineIndex({ ...update, lines });
    const match = lines[index]?.match(
      /^([^:]+:[ \t]*)(["']?)([^"'\s]+)\2([ \t]*(?:#.*)?\r?)$/,
    );
    if (!match || match[3] !== update.expected)
      throw new Error(
        'Catalog entry changed during scan: ' + update.packageName,
      );
    lines[index] =
      match[1] + match[2] + update.targetVersion + match[2] + match[4];
  }
  return lines.join('\n');
}

function findCatalogEntryLineIndex({
  catalogName,
  lines,
  packageName,
}: {
  catalogName: string;
  lines: string[];
  packageName: string;
}): number {
  let mode: 'catalog' | 'catalogs' | null = null;
  let currentNamedCatalog: string | null = null;

  for (const [index, rawLine] of lines.entries()) {
    const line = rawLine.replace(/\t/g, '  ');
    const trimmed = line.trim();

    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }

    const indent = line.length - line.trimStart().length;

    if (indent === 0) {
      currentNamedCatalog = null;
      if (trimmed === 'catalog:') {
        mode = 'catalog';
      } else if (trimmed === 'catalogs:') {
        mode = 'catalogs';
      } else {
        mode = null;
      }
      continue;
    }

    if (catalogName === 'default' && mode === 'catalog' && indent >= 2) {
      const entry = parseYamlKeyValue(trimmed);
      if (entry?.key === packageName) {
        return index;
      }
      continue;
    }

    if (mode !== 'catalogs') {
      continue;
    }

    if (indent === 2 && trimmed.endsWith(':')) {
      currentNamedCatalog = trimmed.slice(0, -1).trim();
      continue;
    }

    if (indent >= 4 && currentNamedCatalog === catalogName) {
      const entry = parseYamlKeyValue(trimmed);
      if (entry?.key === packageName) {
        return index;
      }
    }
  }

  return -1;
}

function parseYamlKeyValue(
  line: string,
): { key: string; value: string } | null {
  const separatorIndex = line.indexOf(':');
  if (separatorIndex === -1) {
    return null;
  }

  const key = stripYamlQuotes(line.slice(0, separatorIndex).trim());
  const value = stripYamlQuotes(line.slice(separatorIndex + 1).trim());

  if (key.length === 0 || value.length === 0) {
    return null;
  }

  return { key, value };
}

function stripYamlQuotes(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  return value;
}
