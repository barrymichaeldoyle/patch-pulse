import { fetchNpmLatestVersionManifest } from '@patch-pulse/shared';

export async function releaseNotes(name: string, version: string) {
  const { repository } = await fetchNpmLatestVersionManifest(name);
  const raw =
    typeof repository === 'object' && repository && 'url' in repository
      ? repository.url
      : repository;
  if (typeof raw !== 'string') return;
  const repo =
    /^(?:(?:git\+)?(?:https?|git|ssh):\/\/(?:git@)?github\.com\/|git@github\.com:|github:)?([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
      raw,
    );
  if (!repo || /^\.{1,2}$/.test(repo[2])) return;
  const path = repo[1] + '/' + repo[2];
  for (const tag of ['v' + version, version]) {
    const suffix = '/releases/tags/' + encodeURIComponent(tag);
    const response = await fetch(
      'https://api.github.com/repos/' + path + suffix,
      { signal: AbortSignal.timeout(5000) },
    );
    if (response.status === 404) continue;
    if (!response.ok) break;
    const data = (await response.json()) as { body?: unknown };
    return {
      url:
        'https://github.com/' +
        path +
        '/releases/tag/' +
        encodeURIComponent(tag),
      body: typeof data.body === 'string' ? data.body.slice(0, 800) : '',
    };
  }
  return { url: 'https://github.com/' + path + '/releases', body: '' };
}
