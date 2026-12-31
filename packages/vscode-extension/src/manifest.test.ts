import { afterEach, expect, it, vi } from 'vitest';
import { dependencies } from './manifest';
import { releaseNotes } from './releases';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('locates version strings independently across sections and inline JSON', () => {
  const text =
    '{"name":"pkg","dependencies":{"pkg":"^1.0.0","local":"workspace:*"},"devDependencies":{"pkg":"~2.0.0"}}';
  const rows = dependencies(text);
  expect(rows.map((r) => text.slice(r.offset, r.end))).toEqual([
    '"^1.0.0"',
    '"~2.0.0"',
  ]);
  expect(dependencies(text.slice(0, -1))).toEqual([]);
});
it('tries v-prefixed and bare release tags and returns bounded text', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        repository: { url: 'git+https://github.com/team/repo.git' },
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ body: 'a'.repeat(900) }));
  vi.stubGlobal('fetch', fetch);
  expect(await releaseNotes('pkg', '2.0.0')).toEqual({
    body: 'a'.repeat(800),
    url: 'https://github.com/team/repo/releases/tag/2.0.0',
  });
  expect(fetch.mock.calls[1][0]).toBe(
    'https://api.github.com/repos/team/repo/releases/tags/v2.0.0',
  );
});
it('avoids sending release requests to publisher-provided lookalike domains', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ repository: 'https://github.com.example.com/team/repo' }),
    );
  vi.stubGlobal('fetch', fetch);
  expect(await releaseNotes('pkg', '2.0.0')).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(1);
});
