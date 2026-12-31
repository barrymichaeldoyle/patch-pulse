import { describe, expect, it } from 'vitest';
import { formatUpdateLine as formatDiscordUpdateLine } from './discord/format';
import { formatUpdateLine } from './slack/format';
import { normalizeGitHubRepoUrl } from './slack/links';

const EXPECTED = 'https://github.com/owner/repo.js';

describe('normalizeGitHubRepoUrl', () => {
  it.each([
    'https://github.com/owner/repo.js',
    'http://github.com/owner/repo.js',
    'https://www.github.com/owner/repo.js',
    'git+https://github.com/owner/repo.js.git',
    'git://github.com/owner/repo.js.git',
    'git+ssh://git@github.com/owner/repo.js.git',
    'ssh://git@github.com/owner/repo.js.git',
    'git@github.com:owner/repo.js.git',
    'github:owner/repo.js',
    'owner/repo.js',
    'https://github.com/owner/repo.js.git/',
    'https://github.com/owner/repo.js#readme',
    'https://github.com/owner/repo.js/tree/main/packages/a',
  ])('normalizes %s', (repository) => {
    expect(normalizeGitHubRepoUrl(repository)).toBe(EXPECTED);
    expect(normalizeGitHubRepoUrl({ type: 'git', url: repository })).toBe(
      EXPECTED,
    );
  });

  it.each([
    undefined,
    null,
    42,
    {},
    { url: 42 },
    '',
    'https://github.com/owner',
    'https://gitlab.com/owner/repo',
    'gitlab:owner/repo',
    'https://github.com.evil.example/owner/repo',
    'https://evil.example/github.com/owner/repo',
    'https://github.com@evil.example/owner/repo',
    'https://github.com/owner/repo|click>',
  ])('discards %j', (repository) => {
    expect(normalizeGitHubRepoUrl(repository)).toBeUndefined();
  });
});

describe('update line release links', () => {
  const versions = Object.fromEntries(
    Array.from({ length: 13 }, (_, patch) => [`1.0.${patch}`, {}]),
  );

  it.each([
    ['Slack', formatUpdateLine],
    ['Discord', formatDiscordUpdateLine],
  ])('%s keeps the ten newest releases', (_name, format) => {
    const line = format(
      'pkg',
      '1.0.0',
      '1.0.12',
      'patch',
      { versions },
      EXPECTED,
    );
    expect(line).toContain(`${EXPECTED}/releases/tag/v1.0.12`);
    expect(line).toContain(`${EXPECTED}/releases/tag/v1.0.3`);
    expect(line).not.toContain('/releases/tag/v1.0.2');
    expect(line).not.toContain('/releases/tag/v1.0.1|');
  });
});
