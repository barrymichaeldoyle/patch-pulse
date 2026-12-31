import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifySlackRequest } from './slack/verify';

const SECRET = 'test-signing-secret';
const BODY = '{"type":"event_callback"}';

async function signedRequest({
  secret = SECRET,
  timestamp = Math.floor(Date.now() / 1000),
}: { secret?: string; timestamp?: number } = {}): Promise<Request> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`v0:${timestamp}:${BODY}`),
  );
  const hex = Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  return new Request('https://example.convex.site/slack/events', {
    method: 'POST',
    headers: {
      'X-Slack-Request-Timestamp': String(timestamp),
      'X-Slack-Signature': `v0=${hex}`,
    },
    body: BODY,
  });
}

describe('verifySlackRequest', () => {
  beforeEach(() => {
    vi.stubEnv('SLACK_SIGNING_SECRET', SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('returns the body for a correctly signed request', async () => {
    expect(await verifySlackRequest(await signedRequest())).toBe(BODY);
  });

  it('rejects requests when the signing secret is not configured', async () => {
    vi.stubEnv('SLACK_SIGNING_SECRET', undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(await verifySlackRequest(await signedRequest())).toBeNull();
    expect(errorSpy).toHaveBeenCalledWith('SLACK_SIGNING_SECRET not set');
  });

  it('rejects unsigned requests', async () => {
    const request = new Request('https://example.convex.site/slack/events', {
      method: 'POST',
      body: BODY,
    });
    expect(await verifySlackRequest(request)).toBeNull();
  });

  it('rejects requests signed with a different secret', async () => {
    const request = await signedRequest({ secret: 'wrong' });
    expect(await verifySlackRequest(request)).toBeNull();
  });

  it('rejects requests older than five minutes', async () => {
    const timestamp = Math.floor(Date.now() / 1000) - 301;
    expect(
      await verifySlackRequest(await signedRequest({ timestamp })),
    ).toBeNull();
  });
});
