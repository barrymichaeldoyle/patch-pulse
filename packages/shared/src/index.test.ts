import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PackageVersionCache,
  checkNpmDependencyStatuses,
  createDependencyCheckResult,
  fetchNpmLatestVersionCached,
  fetchNpmLatestVersionManifest,
  fetchNpmPackageManifest,
  fetchNpmPackageManifestConditional,
  getAllDependencyNames,
  resolveLatestVersion,
  getDependencySections,
  getDependencyStatus,
  getDependencyVersion,
  getNpmLatestVersion,
  getUpdateType,
  hasWildcardPrefix,
  isVersionOutdated,
  PACKAGE_JSON_DEPENDENCY_FIELDS,
  parseVersion,
  preserveWildcardPrefix,
} from './index';

// ---------------------------------------------------------------------------
// parseVersion
// ---------------------------------------------------------------------------

describe('parseVersion', () => {
  it('parses a plain version', () => {
    expect(parseVersion('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3 });
  });

  it.each(['^', '~', '>=', '>', '<=', '<'])('strips %s prefix', (prefix) => {
    expect(parseVersion(`${prefix}1.2.3`)).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
    });
  });

  it('parses zeros', () => {
    expect(parseVersion('0.0.0')).toEqual({ major: 0, minor: 0, patch: 0 });
  });

  it('throws on invalid version', () => {
    expect(() => parseVersion('not-a-version')).toThrow(
      'Invalid version format',
    );
  });
});

// ---------------------------------------------------------------------------
// hasWildcardPrefix
// ---------------------------------------------------------------------------

describe('hasWildcardPrefix', () => {
  it.each(['^1.0.0', '~1.0.0', '>=1.0.0', '>1.0.0'])(
    'returns true for %s',
    (v) => {
      expect(hasWildcardPrefix(v)).toBe(true);
    },
  );

  it('returns false for a plain version', () => {
    expect(hasWildcardPrefix('1.0.0')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// preserveWildcardPrefix
// ---------------------------------------------------------------------------

describe('preserveWildcardPrefix', () => {
  it('preserves ^ prefix', () => {
    expect(preserveWildcardPrefix('^1.0.0', '2.0.0')).toBe('^2.0.0');
  });

  it('preserves ~ prefix', () => {
    expect(preserveWildcardPrefix('~1.0.0', '1.1.0')).toBe('~1.1.0');
  });

  it('preserves >= prefix', () => {
    expect(preserveWildcardPrefix('>=1.0.0', '2.0.0')).toBe('>=2.0.0');
  });

  it('returns plain version when no prefix', () => {
    expect(preserveWildcardPrefix('1.0.0', '2.0.0')).toBe('2.0.0');
  });
});

// ---------------------------------------------------------------------------
// isVersionOutdated
// ---------------------------------------------------------------------------

describe('isVersionOutdated', () => {
  it('returns false when versions are equal', () => {
    expect(isVersionOutdated({ current: '1.0.0', latest: '1.0.0' })).toBe(
      false,
    );
  });

  it('returns true for a major bump', () => {
    expect(isVersionOutdated({ current: '1.0.0', latest: '2.0.0' })).toBe(true);
  });

  it('returns true for a minor bump', () => {
    expect(isVersionOutdated({ current: '1.0.0', latest: '1.1.0' })).toBe(true);
  });

  it('returns true for a patch bump', () => {
    expect(isVersionOutdated({ current: '1.0.0', latest: '1.0.1' })).toBe(true);
  });

  it('returns false when current is ahead', () => {
    expect(isVersionOutdated({ current: '2.0.0', latest: '1.0.0' })).toBe(
      false,
    );
  });

  it('returns false on invalid version instead of throwing', () => {
    expect(isVersionOutdated({ current: 'invalid', latest: '1.0.0' })).toBe(
      false,
    );
  });

  it('handles wildcard prefixes', () => {
    expect(isVersionOutdated({ current: '^1.0.0', latest: '1.1.0' })).toBe(
      true,
    );
  });
});

// ---------------------------------------------------------------------------
// getUpdateType
// ---------------------------------------------------------------------------

describe('getUpdateType', () => {
  it('detects major', () => {
    expect(getUpdateType({ current: '1.0.0', latest: '2.0.0' })).toBe('major');
  });

  it('detects minor', () => {
    expect(getUpdateType({ current: '1.0.0', latest: '1.1.0' })).toBe('minor');
  });

  it('detects patch', () => {
    expect(getUpdateType({ current: '1.0.0', latest: '1.0.1' })).toBe('patch');
  });

  it('returns patch on invalid version instead of throwing', () => {
    expect(getUpdateType({ current: 'invalid', latest: '1.0.0' })).toBe(
      'patch',
    );
  });
});

// ---------------------------------------------------------------------------
// getDependencySections
// ---------------------------------------------------------------------------

describe('getDependencySections', () => {
  it('returns empty object for null', () => {
    expect(getDependencySections(null)).toEqual({});
  });

  it('returns empty object for undefined', () => {
    expect(getDependencySections(undefined)).toEqual({});
  });

  it('returns only sections that are present', () => {
    const result = getDependencySections({
      dependencies: { react: '18.0.0' },
      devDependencies: { typescript: '6.0.0' },
    });
    expect(result).toEqual({
      dependencies: { react: '18.0.0' },
      devDependencies: { typescript: '6.0.0' },
    });
    expect(result).not.toHaveProperty('peerDependencies');
    expect(result).not.toHaveProperty('optionalDependencies');
  });

  it('covers all four dependency fields', () => {
    const pkg = {
      dependencies: { a: '1.0.0' },
      devDependencies: { b: '1.0.0' },
      peerDependencies: { c: '1.0.0' },
      optionalDependencies: { d: '1.0.0' },
    };
    expect(Object.keys(getDependencySections(pkg))).toEqual(
      PACKAGE_JSON_DEPENDENCY_FIELDS.filter((f) => f in pkg),
    );
  });
});

// ---------------------------------------------------------------------------
// getAllDependencyNames
// ---------------------------------------------------------------------------

describe('getAllDependencyNames', () => {
  it('returns empty array for null', () => {
    expect(getAllDependencyNames(null)).toEqual([]);
  });

  it('returns names from all sections', () => {
    const names = getAllDependencyNames({
      dependencies: { react: '18.0.0' },
      devDependencies: { vitest: '2.0.0' },
      peerDependencies: { typescript: '6.0.0' },
    });
    expect(names).toContain('react');
    expect(names).toContain('vitest');
    expect(names).toContain('typescript');
  });

  it('deduplicates names across sections', () => {
    const names = getAllDependencyNames({
      dependencies: { react: '18.0.0' },
      peerDependencies: { react: '>=17.0.0' },
    });
    expect(names.filter((n) => n === 'react')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// getDependencyVersion
// ---------------------------------------------------------------------------

describe('getDependencyVersion', () => {
  const pkg = {
    dependencies: { react: '18.0.0' },
    devDependencies: { vitest: '2.0.0' },
  };

  it('finds version in dependencies', () => {
    expect(getDependencyVersion(pkg, 'react')).toBe('18.0.0');
  });

  it('finds version in devDependencies', () => {
    expect(getDependencyVersion(pkg, 'vitest')).toBe('2.0.0');
  });

  it('returns undefined for unknown package', () => {
    expect(getDependencyVersion(pkg, 'unknown')).toBeUndefined();
  });

  it('returns undefined for null packageJson', () => {
    expect(getDependencyVersion(null, 'react')).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// createDependencyCheckResult
// ---------------------------------------------------------------------------

describe('createDependencyCheckResult', () => {
  it('marks outdated when latest is newer', () => {
    const result = createDependencyCheckResult({
      packageName: 'react',
      currentVersion: '17.0.0',
      latestVersion: '18.0.0',
    });
    expect(result.isOutdated).toBe(true);
    expect(result.updateType).toBe('major');
  });

  it('marks not outdated when up to date', () => {
    const result = createDependencyCheckResult({
      packageName: 'react',
      currentVersion: '18.0.0',
      latestVersion: '18.0.0',
    });
    expect(result.isOutdated).toBe(false);
    expect(result.updateType).toBeUndefined();
  });

  it('marks not outdated when no latest version', () => {
    const result = createDependencyCheckResult({
      packageName: 'react',
      currentVersion: '18.0.0',
    });
    expect(result.isOutdated).toBe(false);
    expect(result.updateType).toBeUndefined();
  });

  it('includes category when provided', () => {
    const result = createDependencyCheckResult({
      packageName: 'react',
      currentVersion: '18.0.0',
      category: 'dependencies',
    });
    expect(result.category).toBe('dependencies');
  });
});

// ---------------------------------------------------------------------------
// getDependencyStatus
// ---------------------------------------------------------------------------

describe('getDependencyStatus', () => {
  it('returns not-found when no latest version', () => {
    const result = getDependencyStatus({
      packageName: 'react',
      currentVersion: '18.0.0',
    });
    expect(result.status).toBe('not-found');
  });

  it('returns lookup-failed when lookup failure is explicit', () => {
    const result = getDependencyStatus({
      packageName: 'react',
      currentVersion: '18.0.0',
      status: 'lookup-failed',
    });
    expect(result.status).toBe('lookup-failed');
  });

  it('returns latest-tag for "latest" current version', () => {
    const result = getDependencyStatus({
      packageName: 'react',
      currentVersion: 'latest',
      latestVersion: '18.0.0',
    });
    expect(result.status).toBe('latest-tag');
  });

  it('returns latest-tag for "*" current version', () => {
    const result = getDependencyStatus({
      packageName: 'react',
      currentVersion: '*',
      latestVersion: '18.0.0',
    });
    expect(result.status).toBe('latest-tag');
  });

  it('returns update-available when outdated', () => {
    const result = getDependencyStatus({
      packageName: 'react',
      currentVersion: '17.0.0',
      latestVersion: '18.0.0',
    });
    expect(result.status).toBe('update-available');
  });

  it('returns up-to-date when current matches latest', () => {
    const result = getDependencyStatus({
      packageName: 'react',
      currentVersion: '18.0.0',
      latestVersion: '18.0.0',
    });
    expect(result.status).toBe('up-to-date');
  });
});

// ---------------------------------------------------------------------------
// getNpmLatestVersion
// ---------------------------------------------------------------------------

describe('getNpmLatestVersion', () => {
  it('returns the latest version from dist-tags', () => {
    expect(getNpmLatestVersion({ 'dist-tags': { latest: '18.0.0' } })).toBe(
      '18.0.0',
    );
  });

  it('returns undefined for null manifest', () => {
    expect(getNpmLatestVersion(null)).toBeUndefined();
  });

  it('returns undefined when dist-tags is missing', () => {
    expect(getNpmLatestVersion({})).toBeUndefined();
  });

  it('returns undefined when latest tag is missing', () => {
    expect(getNpmLatestVersion({ 'dist-tags': {} })).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// PackageVersionCache
// ---------------------------------------------------------------------------

describe('PackageVersionCache', () => {
  it('stores and retrieves a version', () => {
    const cache = new PackageVersionCache({ defaultTtlMs: 60_000 });
    cache.set('react', '18.0.0', undefined);
    expect(cache.getVersion('react')).toBe('18.0.0');
  });

  it('returns null for a missing entry', () => {
    const cache = new PackageVersionCache({ defaultTtlMs: 60_000 });
    expect(cache.getVersion('react')).toBeNull();
  });

  it('returns null after TTL expires', () => {
    vi.useFakeTimers();
    const cache = new PackageVersionCache({ defaultTtlMs: 1_000 });
    cache.set('react', '18.0.0', undefined);
    vi.advanceTimersByTime(1_001);
    expect(cache.getVersion('react')).toBeNull();
    vi.useRealTimers();
  });

  it('respects per-package TTL override', () => {
    vi.useFakeTimers();
    const cache = new PackageVersionCache({
      defaultTtlMs: 60_000,
      ttlByPackageName: { react: 500 },
    });
    cache.set('react', '18.0.0', undefined);
    cache.set('vue', '3.0.0', undefined);
    vi.advanceTimersByTime(600);
    expect(cache.getVersion('react')).toBeNull();
    expect(cache.getVersion('vue')).toBe('3.0.0');
    vi.useRealTimers();
  });

  it('clears a specific package', () => {
    const cache = new PackageVersionCache({ defaultTtlMs: 60_000 });
    cache.set('react', '18.0.0', undefined);
    cache.set('vue', '3.0.0', undefined);
    cache.clear('react');
    expect(cache.getVersion('react')).toBeNull();
    expect(cache.getVersion('vue')).toBe('3.0.0');
  });

  it('clears all entries', () => {
    const cache = new PackageVersionCache({ defaultTtlMs: 60_000 });
    cache.set('react', '18.0.0', undefined);
    cache.set('vue', '3.0.0', undefined);
    cache.clearAll();
    expect(cache.getVersion('react')).toBeNull();
    expect(cache.getVersion('vue')).toBeNull();
  });

  it('stores and retrieves typed meta', () => {
    const cache = new PackageVersionCache<{ tracked: boolean }>({
      defaultTtlMs: 60_000,
    });
    cache.set('react', '18.0.0', { tracked: true });
    expect(cache.get('react')?.meta).toEqual({ tracked: true });
  });
});

// ---------------------------------------------------------------------------
// resolveLatestVersion
// ---------------------------------------------------------------------------

describe('resolveLatestVersion', () => {
  const NOW = Date.parse('2026-10-07T12:00:00Z');
  const hoursAgo = (hours: number) =>
    new Date(NOW - hours * 60 * 60 * 1000).toISOString();
  const DAY_MS = 24 * 60 * 60 * 1000;

  const manifest = {
    'dist-tags': { latest: '2.1.0' },
    versions: {
      '1.9.0': {},
      '2.0.0': {},
      '2.0.1': {},
      '2.1.0': {},
      '2.2.0-beta.1': {},
    },
    time: {
      '1.9.0': hoursAgo(24 * 30),
      '2.0.0': hoursAgo(24 * 5),
      '2.0.1': hoursAgo(30),
      '2.1.0': hoursAgo(3),
      '2.2.0-beta.1': hoursAgo(1),
    },
  };

  it('returns the latest dist-tag when no policy is given', () => {
    expect(resolveLatestVersion('pkg', manifest)).toEqual({
      latestVersion: '2.1.0',
    });
  });

  it('returns the latest dist-tag when it is old enough', () => {
    expect(
      resolveLatestVersion('pkg', manifest, {
        releaseAge: { minimumAgeMs: 60 * 60 * 1000 },
        now: NOW,
      }),
    ).toEqual({ latestVersion: '2.1.0' });
  });

  it('falls back to the newest stable version that satisfies the age gate', () => {
    expect(
      resolveLatestVersion('pkg', manifest, {
        releaseAge: { minimumAgeMs: DAY_MS },
        now: NOW,
      }),
    ).toEqual({ latestVersion: '2.0.1', withheldVersion: '2.1.0' });
  });

  it('never falls back to a prerelease', () => {
    const withYoungStable = {
      ...manifest,
      'dist-tags': { latest: '2.1.0' },
      time: { ...manifest.time, '2.0.1': hoursAgo(2), '2.0.0': hoursAgo(2) },
    };
    expect(
      resolveLatestVersion('pkg', withYoungStable, {
        releaseAge: { minimumAgeMs: DAY_MS },
        now: NOW,
      }),
    ).toEqual({ latestVersion: '1.9.0', withheldVersion: '2.1.0' });
  });

  it('reports no eligible version when everything is too new', () => {
    expect(
      resolveLatestVersion('pkg', manifest, {
        releaseAge: { minimumAgeMs: 365 * DAY_MS },
        now: NOW,
      }),
    ).toEqual({ latestVersion: undefined, withheldVersion: '2.1.0' });
  });

  it('skips the gate for excluded packages', () => {
    expect(
      resolveLatestVersion('pkg', manifest, {
        releaseAge: {
          minimumAgeMs: DAY_MS,
          isExcluded: (name) => name === 'pkg',
        },
        now: NOW,
      }),
    ).toEqual({ latestVersion: '2.1.0' });
  });

  it('skips the gate for an excluded specific version', () => {
    expect(
      resolveLatestVersion('pkg', manifest, {
        releaseAge: {
          minimumAgeMs: DAY_MS,
          isExcluded: (_name, version) => version === '2.1.0',
        },
        now: NOW,
      }),
    ).toEqual({ latestVersion: '2.1.0' });
  });

  it('treats versions with unknown publish times as old enough', () => {
    const noTimes = { ...manifest, time: undefined };
    expect(
      resolveLatestVersion('pkg', noTimes, {
        releaseAge: { minimumAgeMs: DAY_MS },
        now: NOW,
      }),
    ).toEqual({ latestVersion: '2.1.0' });
  });
});

describe('getDependencyStatus with a withheld version', () => {
  it('reports up-to-date and keeps the withheld version when nothing is eligible', () => {
    const result = getDependencyStatus({
      packageName: 'pkg',
      currentVersion: '1.0.0',
      latestVersion: undefined,
      withheldVersion: '1.1.0',
    });
    expect(result.status).toBe('up-to-date');
    expect(result.isOutdated).toBe(false);
    expect(result.withheldVersion).toBe('1.1.0');
  });
});

describe('checkNpmDependencyStatuses with a release age policy', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('requests full metadata and withholds versions that are too young', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          'dist-tags': { latest: '18.1.0' },
          versions: { '18.0.0': {}, '18.1.0': {} },
          time: {
            '18.0.0': new Date(Date.now() - 10 * 86_400_000).toISOString(),
            '18.1.0': new Date(Date.now() - 60_000).toISOString(),
          },
        }),
        { status: 200 },
      ),
    );

    const results = await checkNpmDependencyStatuses(
      { react: '18.0.0' },
      { releaseAge: { minimumAgeMs: 86_400_000 } },
    );

    expect(results[0]).toMatchObject({
      status: 'up-to-date',
      latestVersion: '18.0.0',
      withheldVersion: '18.1.0',
    });
    const headers = new Headers(fetchSpy.mock.calls[0][1]?.headers);
    expect(headers.get('Accept')).toBe('application/json');
  });

  it('keeps using the abbreviated manifest without a policy', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ 'dist-tags': { latest: '18.0.0' } }), {
        status: 200,
      }),
    );
    await checkNpmDependencyStatuses({ react: '17.0.0' });
    const headers = new Headers(fetchSpy.mock.calls[0][1]?.headers);
    expect(headers.get('Accept')).toBe('application/vnd.npm.install-v1+json');
  });
});

// ---------------------------------------------------------------------------
// fetchNpmPackageManifestConditional
// ---------------------------------------------------------------------------

describe('fetchNpmPackageManifestConditional', () => {
  beforeEach(() => {
    vi.spyOn(global, 'fetch');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the manifest and response ETag when no etag is provided', async () => {
    const manifest = { 'dist-tags': { latest: '18.0.0' } };
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify(manifest), {
        status: 200,
        headers: { ETag: '"abc"' },
      }),
    );
    const result = await fetchNpmPackageManifestConditional('react');
    expect(result).toEqual({ status: 'modified', manifest, etag: '"abc"' });
    const headers = new Headers(vi.mocked(fetch).mock.calls[0][1]?.headers);
    expect(headers.get('If-None-Match')).toBeNull();
  });

  it('sends If-None-Match and returns not-modified on 304', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 304 }));
    const result = await fetchNpmPackageManifestConditional('react', {
      etag: '"abc"',
    });
    expect(result).toEqual({ status: 'not-modified', etag: '"abc"' });
    const headers = new Headers(vi.mocked(fetch).mock.calls[0][1]?.headers);
    expect(headers.get('If-None-Match')).toBe('"abc"');
  });

  it('returns the new manifest and ETag when the stored etag is stale', async () => {
    const manifest = { 'dist-tags': { latest: '19.0.0' } };
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify(manifest), {
        status: 200,
        headers: { ETag: '"def"' },
      }),
    );
    const result = await fetchNpmPackageManifestConditional('react', {
      etag: '"abc"',
    });
    expect(result).toEqual({ status: 'modified', manifest, etag: '"def"' });
  });

  it('throws on non-ok response', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response('Not Found', { status: 404, statusText: 'Not Found' }),
    );
    await expect(
      fetchNpmPackageManifestConditional('nonexistent', { etag: '"abc"' }),
    ).rejects.toThrow('HTTP 404');
  });
});

// ---------------------------------------------------------------------------
// fetchNpmPackageManifest
// ---------------------------------------------------------------------------

describe('fetchNpmPackageManifest', () => {
  beforeEach(() => {
    vi.spyOn(global, 'fetch');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns parsed manifest on success', async () => {
    const manifest = { 'dist-tags': { latest: '18.0.0' } };
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify(manifest), { status: 200 }),
    );
    const result = await fetchNpmPackageManifest('react');
    expect(result).toEqual(manifest);
  });

  it('throws on non-ok response', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response('Not Found', { status: 404, statusText: 'Not Found' }),
    );
    await expect(fetchNpmPackageManifest('nonexistent')).rejects.toThrow(
      'HTTP 404',
    );
  });

  it('passes userAgent header when provided', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({}), { status: 200 }),
    );
    await fetchNpmPackageManifest('react', { userAgent: 'test-agent/1.0' });
    expect(fetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ 'User-Agent': 'test-agent/1.0' }),
      }),
    );
  });

  it('uses custom registryUrl when provided', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({}), { status: 200 }),
    );
    await fetchNpmPackageManifest('react', {
      registryUrl: 'https://my-registry.example.com',
    });
    expect(fetch).toHaveBeenCalledWith(
      'https://my-registry.example.com/react',
      expect.any(Object),
    );
  });
});

// ---------------------------------------------------------------------------
// fetchNpmLatestVersionCached
// ---------------------------------------------------------------------------

describe('fetchNpmLatestVersionCached', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns cached version without fetching', async () => {
    const cache = new PackageVersionCache({ defaultTtlMs: 60_000 });
    cache.set('react', '18.0.0', undefined);
    const fetchSpy = vi.spyOn(global, 'fetch');
    const version = await fetchNpmLatestVersionCached('react', { cache });
    expect(version).toBe('18.0.0');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fetches and caches on cache miss', async () => {
    const cache = new PackageVersionCache({ defaultTtlMs: 60_000 });
    vi.spyOn(global, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ 'dist-tags': { latest: '18.0.0' } }), {
        status: 200,
      }),
    );
    const version = await fetchNpmLatestVersionCached('react', { cache });
    expect(version).toBe('18.0.0');
    expect(cache.getVersion('react')).toBe('18.0.0');
  });
});

// ---------------------------------------------------------------------------
// checkNpmDependencyStatuses
// ---------------------------------------------------------------------------

describe('checkNpmDependencyStatuses', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns statuses for all dependencies', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ 'dist-tags': { latest: '18.0.0' } }), {
        status: 200,
      }),
    );
    const results = await checkNpmDependencyStatuses({ react: '17.0.0' });
    expect(results).toHaveLength(1);
    expect(results[0].packageName).toBe('react');
    expect(results[0].status).toBe('update-available');
  });

  it('calls onResolved for each package', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ 'dist-tags': { latest: '18.0.0' } }), {
        status: 200,
      }),
    );
    const onResolved = vi.fn();
    await checkNpmDependencyStatuses(
      { react: '17.0.0', vue: '3.0.0' },
      { onResolved },
    );
    expect(onResolved).toHaveBeenCalledTimes(2);
    expect(onResolved).toHaveBeenCalledWith(
      expect.objectContaining({ totalCount: 2 }),
    );
  });

  it('calls onError and returns lookup-failed on fetch failure', async () => {
    vi.spyOn(global, 'fetch').mockRejectedValue(new Error('network error'));
    const onError = vi.fn();
    const results = await checkNpmDependencyStatuses(
      { react: '17.0.0' },
      { onError },
    );
    expect(onError).toHaveBeenCalledOnce();
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('lookup-failed');
  });

  it('returns not-found on HTTP 404', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response('Not Found', { status: 404, statusText: 'Not Found' }),
    );

    const results = await checkNpmDependencyStatuses({ react: '17.0.0' });

    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('not-found');
  });
});

// ---------------------------------------------------------------------------
// fetchNpmLatestVersionManifest
// ---------------------------------------------------------------------------

describe('fetchNpmLatestVersionManifest', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('requests the latest version document for a scoped package', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ repository: 'github:owner/repo' })),
    );
    vi.stubGlobal('fetch', fetchMock);

    const manifest = await fetchNpmLatestVersionManifest('@scope/pkg');

    expect(manifest.repository).toBe('github:owner/repo');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://registry.npmjs.org/%40scope%2Fpkg/latest',
      expect.anything(),
    );
  });

  it('throws with the HTTP status on failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 404 })),
    );
    await expect(fetchNpmLatestVersionManifest('nope')).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('registry resilience', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it('retries transient failures once with the original ETag', async () => {
    const mock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 304 }));
    vi.stubGlobal('fetch', mock);
    const result = fetchNpmPackageManifestConditional('foo', { etag: 'abc' });
    await vi.advanceTimersByTimeAsync(250);
    expect(await result).toEqual({ status: 'not-modified', etag: 'abc' });
    expect(mock.mock.calls[1][1].headers['If-None-Match']).toBe('abc');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('bounds both stalled attempts including response reads', async () => {
    const mock = vi.fn((_url, { signal }) => ({
      status: 200,
      ok: true,
      headers: new Headers(),
      json: () =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('timeout'))),
        ),
    }));
    vi.stubGlobal('fetch', mock);
    const result = expect(fetchNpmLatestVersionManifest('foo')).rejects.toThrow(
      'timeout',
    );
    await vi.advanceTimersByTimeAsync(20250);
    await result;
    expect(mock).toHaveBeenCalledTimes(2);
  });
  it('does not retry before a long Retry-After', async () => {
    const mock = vi
      .fn()
      .mockResolvedValue(
        new Response(null, { status: 429, headers: { 'Retry-After': '60' } }),
      );
    vi.stubGlobal('fetch', mock);
    await expect(fetchNpmPackageManifest('foo')).rejects.toMatchObject({
      status: 429,
    });
    expect(mock).toHaveBeenCalledTimes(1);
  });
  it('recovers from a network error', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockRejectedValueOnce(new TypeError('offline'))
        .mockResolvedValueOnce(Response.json({ name: 'foo' })),
    );
    const result = fetchNpmPackageManifest('foo');
    await vi.advanceTimersByTimeAsync(250);
    expect(await result).toEqual({ name: 'foo' });
  });
});

describe('dependency version baselines', () => {
  it.each([
    ['4.x', '5.0.0', 'major'],
    ['^4', '4.1.0', 'minor'],
    ['1.0.0-rc.2', '1.0.0', 'patch'],
    ['npm:foo@~1.2', '1.2.1', 'patch'],
  ])('compares %s with %s', (currentVersion, latestVersion, updateType) => {
    expect(
      getDependencyStatus({ packageName: 'x', currentVersion, latestVersion }),
    ).toMatchObject({ status: 'update-available', updateType });
  });
  it('marks unsupported references as unknown', () => {
    expect(
      getDependencyStatus({
        packageName: 'x',
        currentVersion: 'git+ssh://example/repo',
        latestVersion: '1.0.0',
      }).status,
    ).toBe('unsupported');
  });
});

it('never lowers a version cap to an older registry version', () => {
  expect(isVersionOutdated({ current: '<=3.0.0', latest: '2.0.0' })).toBe(
    false,
  );
});
