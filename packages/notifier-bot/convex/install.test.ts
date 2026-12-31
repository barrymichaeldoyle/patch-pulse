import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import schema from './schema';
import { verifyDiscordRequest } from './discord/verify';
const modules = import.meta.glob('./**/*.ts');
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('binds Slack OAuth to the installing browser and clears state on success', async () => {
  vi.stubEnv('SLACK_CLIENT_ID', 'client');
  vi.stubEnv('SLACK_CLIENT_SECRET', 'secret');
  vi.stubEnv(
    'SLACK_REDIRECT_URI',
    'https://example.convex.site/slack/oauth-callback',
  );
  const t = convexTest(schema, modules);
  const start = await t.fetch('/slack/install');
  const state = new URL(start.headers.get('location')!).searchParams.get(
    'state',
  );
  expect(state).toBeTruthy();
  const cookie = start.headers.get('set-cookie')!;
  expect(cookie).toContain('Secure; HttpOnly; SameSite=Lax; Max-Age=600');
  const headers = { cookie: 'other=1; ' + cookie.split(';')[0] };
  const callback = '/slack/oauth-callback?code=test';
  const exchange = vi.fn(async () =>
    Response.json({
      ok: true,
      access_token: 'token',
      bot_user_id: 'bot',
      team: { id: 'T', name: 'Team' },
      authed_user: { id: 'U' },
    }),
  );
  vi.stubGlobal('fetch', exchange);
  expect((await t.fetch(callback, { headers })).status).toBe(400);
  expect((await t.fetch(callback + '&state=wrong', { headers })).status).toBe(
    400,
  );
  expect((await t.fetch(callback + '&state=' + state)).status).toBe(400);
  expect(exchange).not.toHaveBeenCalled();
  const result = await t.fetch(callback + '&state=' + state, { headers });
  expect(result.status).toBe(200);
  expect(result.headers.get('set-cookie')).toContain('Max-Age=0');
  expect(exchange).toHaveBeenCalledWith(
    'https://slack.com/api/oauth.v2.access',
    expect.objectContaining({ method: 'POST' }),
  );
});

it('accepts signed Discord requests only within five minutes', async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const hex = (data: ArrayBuffer) =>
    Array.from(new Uint8Array(data), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
  vi.stubEnv(
    'DISCORD_PUBLIC_KEY',
    hex(await crypto.subtle.exportKey('raw', pair.publicKey)),
  );
  const now = Math.floor(Date.now() / 1000);
  for (const stamp of [now, now - 301, now + 301, 'bad']) {
    const signature = await crypto.subtle.sign(
      'Ed25519',
      pair.privateKey,
      new TextEncoder().encode(stamp + '{}'),
    );
    const req = new Request('https://example.org', {
      method: 'POST',
      body: '{}',
      headers: {
        'X-Signature-Ed25519': hex(signature),
        'X-Signature-Timestamp': String(stamp),
      },
    });
    expect(await verifyDiscordRequest(req)).toBe(stamp === now ? '{}' : null);
  }
});
