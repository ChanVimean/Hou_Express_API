import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { vi } from 'vitest';
import { FacebookOAuthService } from './facebook-oauth.service.js';

describe('FacebookOAuthService', () => {
  function setup(role = 'CEO') {
    const config = {
      get: (key: string) => {
        const values: Record<string, string> = {
          FACEBOOK_GRAPH_VERSION: 'v26.0',
          META_APP_ID: 'app-id',
          META_APP_SECRET: 'app-secret',
          FACEBOOK_OAUTH_REDIRECT_URI: 'http://localhost:4000/facebook/pages/connect/callback',
          FACEBOOK_OAUTH_CONFIG_ID: 'config-123',
        };
        return values[key];
      },
      getOrThrow: (key: string) => config.get(key),
    };
    const findFirst = vi.fn().mockResolvedValue({ id: 'user-1', role: { name: role } });
    const saveConnectedPage = vi.fn().mockResolvedValue(true);
    const service = new FacebookOAuthService(config as never, { saveConnectedPage } as never, { user: { findFirst } } as never);
    const fetchMeta = vi.fn().mockImplementation(async (url: URL) => {
      if (url.pathname.endsWith('/oauth/access_token')) return Response.json({ access_token: 'fixture-user-token' });
      if (url.pathname.endsWith('/me/accounts')) {
        return Response.json({ data: [{ id: 'meta-page', name: 'Connected Page', access_token: 'fixture-page-token' }] });
      }
      throw new Error('Unexpected Graph request');
    });
    vi.stubGlobal('fetch', fetchMeta);
    return { service, findFirst, saveConnectedPage, fetchMeta, config };
  }

  afterEach(() => vi.unstubAllGlobals());

  it('includes the Facebook Login for Business configuration ID and authorization-code parameters', async () => {
    const { service } = setup();
    const url = new URL(await service.authorizationUrl('user-1'));

    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v26.0/dialog/oauth');
    expect(url.searchParams.get('client_id')).toBe('app-id');
    expect(url.searchParams.get('config_id')).toBe('config-123');
    expect(url.searchParams.get('scope')).toBeNull();
    expect(url.searchParams.get('response_type')).toBeNull();
    expect(url.searchParams.get('override_default_response_type')).toBeNull();
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:4000/facebook/pages/connect/callback');
    expect(url.searchParams.get('state')).toMatch(/^[^.]+\.[^.]+$/);
  });

  it.each(['CEO', 'MERCHANT'])('passes the verified OAuth user and role for %s and only returns counters and user ID', async (role) => {
    const { service, saveConnectedPage } = setup(role);
    const state = new URL(await service.authorizationUrl('user-1')).searchParams.get('state')!;
    await expect(service.complete('fixture-code', state, 'user-1')).resolves.toEqual({ connected: 1, failed: 0, userId: 'user-1' });
    expect(saveConnectedPage).toHaveBeenCalledWith({ metaPageId: 'meta-page', name: 'Connected Page', accessToken: 'fixture-page-token' }, { id: 'user-1', role });
  });

  it('rejects missing, tampered, expired, and userless state before contacting Meta', async () => {
    const { service, fetchMeta, config } = setup();
    const state = new URL(await service.authorizationUrl('user-1')).searchParams.get('state')!;
    function sign(data: object) {
      const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
      return `${payload}.${createHmac('sha256', config.getOrThrow('META_APP_SECRET')).update(payload).digest('base64url')}`;
    }
    for (const invalid of [undefined, `${state}extra`, `${state}.extra`,
      sign({ userId: 'user-1', role: 'CEO', exp: Date.now() - 1 }),
      sign({ role: 'CEO', exp: Date.now() + 60_000 }),
    ]) {
      await expect(service.complete('fixture-code', invalid, 'user-1')).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(fetchMeta).not.toHaveBeenCalled();
  });

  it('rejects another user’s state, a deleted or disabled user, and a changed role before contacting Meta', async () => {
    const { service, findFirst, fetchMeta } = setup('MERCHANT');
    const state = new URL(await service.authorizationUrl('user-1')).searchParams.get('state')!;
    await expect(service.complete('fixture-code', state, 'other-user')).rejects.toBeInstanceOf(ForbiddenException);
    findFirst.mockResolvedValueOnce(null);
    await expect(service.complete('fixture-code', state, 'user-1')).rejects.toBeInstanceOf(ForbiddenException);
    findFirst.mockResolvedValue({ id: 'user-1', role: { name: 'CEO' } });
    await expect(service.complete('fixture-code', state, 'user-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(fetchMeta).not.toHaveBeenCalled();
  });

  it('refuses OAuth initiation for staff', async () => {
    const { service } = setup('STAFF');
    await expect(service.authorizationUrl('user-1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('omits credential-bearing URLs and provider errors from token exchange failures', async () => {
    const { service, fetchMeta } = setup();
    const state = new URL(await service.authorizationUrl('user-1')).searchParams.get('state')!;
    fetchMeta.mockRejectedValueOnce(new Error('Provider included a credential in the transport error'));
    await expect(service.complete('fixture-code', state, 'user-1')).rejects.toMatchObject({
      message: 'Facebook token exchange failed',
      status: 503,
    });
  });
});
