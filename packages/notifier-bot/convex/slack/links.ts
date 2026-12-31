import { fetchNpmLatestVersionManifest } from '@patch-pulse/shared';

type GitHubRelease = {
  html_url?: string;
};

export function buildNpmPackageUrl(packageName: string): string {
  return `https://www.npmjs.com/package/${packageName}`;
}

/**
 * Turns the `repository` field of an npm manifest into a canonical
 * `https://github.com/<owner>/<repo>` URL. The field is publisher-controlled,
 * so anything that does not resolve to github.com itself is discarded.
 */
export function normalizeGitHubRepoUrl(
  repository: unknown,
): string | undefined {
  const raw =
    repository && typeof repository === 'object' && 'url' in repository
      ? repository.url
      : repository;
  if (typeof raw !== 'string') return undefined;

  const url = raw
    .trim()
    .replace(/^git\+/, '')
    .replace(/^github:/, 'https://github.com/')
    .replace(/^(?:ssh:\/\/)?git@github\.com[:/]/, 'https://github.com/')
    .replace(/^(?:git|ssh|http):\/\//, 'https://')
    // npm shorthand: "owner/repo" means GitHub
    .replace(/^([\w-]+\/[\w.-]+)$/, 'https://github.com/$1');

  const ref = parseGitHubRepoRef(url);
  return ref ? `https://github.com/${ref.owner}/${ref.repo}` : undefined;
}

/**
 * Looks up the GitHub repository of a package's latest version. Links are a
 * nicety, so a failed lookup yields `undefined` instead of throwing.
 */
export async function fetchGitHubRepoUrl(
  packageName: string,
): Promise<string | undefined> {
  try {
    const manifest = await fetchNpmLatestVersionManifest(packageName, {
      userAgent: 'patch-pulse-notifier-bot',
    });
    return normalizeGitHubRepoUrl(manifest.repository);
  } catch (error) {
    console.warn(`could not look up repository for ${packageName}:`, error);
    return undefined;
  }
}

function parseGitHubRepoRef(
  repoUrl: string,
): { owner: string; repo: string } | null {
  try {
    const url = new URL(repoUrl);
    if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') {
      return null;
    }

    const [owner, rawRepo] = url.pathname.split('/').filter(Boolean);
    const repo = rawRepo?.replace(/\.git$/, '');
    if (!owner || !repo) return null;
    if (!/^[\w-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) return null;

    return { owner, repo };
  } catch {
    return null;
  }
}

function normalizeTagCandidates(version: string): string[] {
  return Array.from(new Set([`v${version}`, version]));
}

function buildGitHubHeaders(): HeadersInit {
  const token = process.env.GITHUB_TOKEN;
  return {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'patch-pulse-notifier-bot',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function fetchGitHubReleaseUrl(
  githubRepoUrl: string,
  version: string,
): Promise<string | undefined> {
  const repo = parseGitHubRepoRef(githubRepoUrl);
  if (!repo) return undefined;

  for (const tag of normalizeTagCandidates(version)) {
    try {
      const response = await fetch(
        `https://api.github.com/repos/${repo.owner}/${repo.repo}/releases/tags/${encodeURIComponent(tag)}`,
        {
          headers: buildGitHubHeaders(),
        },
      );

      if (response.status === 404) continue;
      if (!response.ok) return undefined;

      const release = (await response.json()) as GitHubRelease;
      if (release.html_url) return release.html_url;
    } catch {
      return undefined;
    }
  }

  return undefined;
}

export function formatSlackPackageLink(packageName: string): string {
  return `*<${buildNpmPackageUrl(packageName)}|${packageName}>*`;
}

export function formatSlackVersionText(
  version: string,
  githubRepoUrl: string | undefined,
): string {
  return githubRepoUrl ? `<${githubRepoUrl}/releases|${version}>` : version;
}

export async function resolveSlackVersionText(
  version: string,
  githubRepoUrl: string | undefined,
): Promise<string> {
  if (!githubRepoUrl) {
    return `\`${version}\``;
  }

  const releaseUrl = await fetchGitHubReleaseUrl(githubRepoUrl, version);
  return `<${releaseUrl ?? `${githubRepoUrl}/releases`}|${version}>`;
}
