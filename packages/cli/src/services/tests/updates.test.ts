import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { registryResolver } from '@patch-pulse/shared/registry';
import { checkNpmDependencyStatuses } from '@patch-pulse/shared';
import { runCli } from '../../cli';
import { workspaceRoot, scanWorkspace } from '../workspace';
import { detectPackageManager, updateDependencies } from '../package-manager';

describe('safe updates', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pp-safe-'));
    vi.stubEnv('npm_config_userconfig', join(root, 'user.ini'));
    vi.stubEnv('npm_config_registry', '');
    vi.stubEnv('NPM_CONFIG_REGISTRY', '');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(root, { recursive: true, force: true });
  });
  it('matches the alias target registry and sends credentials only on its configured path', async () => {
    writeFileSync(
      join(root, 'user.ini'),
      '//private.example/path/:_authToken=${TEST_TOKEN}\n',
    );
    writeFileSync(
      join(root, '.npmrc'),
      '@org:registry=https://private.example/path/a/\n@other:registry=https://private.example/another/\n',
    );
    vi.stubEnv('TEST_TOKEN', 'fake');
    const registryFor = registryResolver(root);
    const mock = vi.fn(async () =>
      Response.json({ 'dist-tags': { latest: '5.0.0' } }),
    );
    vi.stubGlobal('fetch', mock);
    const [result] = await checkNpmDependencyStatuses(
      { alias: 'npm:@org/pkg@^4' },
      { registryFor },
    );
    expect(result).toMatchObject({
      packageName: 'alias',
      isOutdated: true,
      updateType: 'major',
    });
    expect(mock).toHaveBeenCalledWith(
      'https://private.example/path/a/%40org%2Fpkg',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer fake' }),
        redirect: 'error',
      }),
    );
    expect(registryFor('@other/a').authorization).toBeUndefined();
    expect(registryFor('public').authorization).toBeUndefined();
  });
  it('rejects project redirection of environment tokens', () => {
    vi.stubEnv('TEST_TOKEN', 'fake');
    writeFileSync(
      join(root, '.npmrc'),
      'registry=https://untrusted.example/\n//untrusted.example/:_authToken=${TEST_TOKEN}\n',
    );
    expect(() => registryResolver(root)('pkg')).toThrow();
  });
  it('preserves exact formatting and restores direct and catalog edits on failed install', async () => {
    const cwd = join(root, 'packages/app');
    mkdirSync(cwd, { recursive: true });
    writeFileSync(
      join(root, 'package.json'),
      '{"packageManager":"pnpm@11.1.0"}',
    );
    writeFileSync(join(root, 'package-lock.json'), '{}');
    const yaml = join(root, 'pnpm-workspace.yaml');
    const file = join(cwd, 'package.json');
    const contents =
      '{\r\n\t"dependencies": { "a":"^1.0.0", "b":"catalog:" }\r\n}';
    const catalog =
      "packages:\r\n  - packages/*\r\ncatalog:\r\n  b: '~1.0.0' # keep\r\n";
    writeFileSync(file, contents);
    writeFileSync(yaml, catalog);
    expect(workspaceRoot(cwd)).toBe(root);
    const manager = detectPackageManager(root);
    expect(manager.name).toBe('pnpm');
    const { projects } = await scanWorkspace(cwd);
    const dependencies = projects[0].sections.dependencies!.map(
      ({ source, packageName }) => ({
        source,
        packageName,
        category: 'Dependencies',
        currentVersion: source.resolvedVersion,
        latestVersion: '1.0.1',
        updateType: 'patch' as const,
      }),
    );
    expect(dependencies).toHaveLength(2);
    const install = vi.fn(async () => {
      expect(readFileSync(file, 'utf8')).toBe(
        contents.replace('1.0.0', '1.0.1'),
      );
      expect(readFileSync(yaml, 'utf8')).toBe(
        catalog.replace('1.0.0', '1.0.1'),
      );
      throw new Error('install failed');
    });
    await expect(
      updateDependencies({
        dependencies,
        cwd: root,
        packageManager: manager,
        runInstallCommand: install,
      }),
    ).rejects.toThrow('install failed');
    expect(readFileSync(file, 'utf8')).toBe(contents);
    expect(readFileSync(yaml, 'utf8')).toBe(catalog);
  });
  it.each([
    ['patch', '1.0.2'],
    ['minor', '1.3.0'],
    ['latest', '2.0.0'],
  ])('previews %s without writing', async (level, target) => {
    const file = join(root, 'package.json');
    const content = '{"dependencies":{"sample":"^1.0.0"}}';
    writeFileSync(file, content);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          'dist-tags': { latest: '2.0.0' },
          versions: { '1.0.2': {}, '1.3.0': {}, '2.0.0': {} },
        }),
      ),
    );
    expect(
      await runCli({ cwd: root, argv: ['--update', level, '--dry-run'] }),
    ).toBe(0);
    const output = vi.mocked(console.log).mock.calls.flat().join(' ');
    expect(output).toContain('Dry run');
    expect(output).toContain('sample: ^1.0.0 → ' + target);
    expect(readFileSync(file, 'utf8')).toBe(content);
  });
  it.each([
    ['--update'],
    ['--update', 'major'],
    ['--update', 'latest', '--json'],
    ['--dry-run', '-i'],
  ])('rejects invalid option combinations %s', async (...argv) => {
    expect(await runCli({ cwd: root, argv })).toBe(1);
  });
});
