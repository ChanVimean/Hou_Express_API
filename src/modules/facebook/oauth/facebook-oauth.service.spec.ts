import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { vi } from 'vitest';
import { FacebookPagePermissions } from '../../../common/constants/permission.constants.js';
import { FacebookOAuthController } from './facebook-oauth.controller.js';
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
    const permissions = Object.values(FacebookPagePermissions).map(slug => ({ permission: { slug } }));
    const findFirst = vi.fn().mockResolvedValue({ id: 'user-1', role: { name: role, permissions } });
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

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ['access_token_exchange', 0],
    ['long_lived_token_exchange', 1],
    ['page_discovery', 2],
  ] as const)('logs sanitized Meta details for %s', async (stage, successfulRequests) => {
    const { service, fetchMeta } = setup();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const state = new URL(await service.authorizationUrl('user-1')).searchParams.get('state')!;
    for (let request = 0; request < successfulRequests; request++) {
      fetchMeta.mockResolvedValueOnce(Response.json({ access_token: 'private-user-token' }));
    }
    fetchMeta.mockResolvedValueOnce(Response.json({
      error: {
        code: 190, error_subcode: 463, fbtrace_id: 'ExampleTrace123',
        message: 'https://example.invalid/?access_token=private-user-token&code=private-auth-code',
      },
    }, { status: 400 }));
    await expect(service.complete('private-auth-code', state, 'user-1')).rejects.toMatchObject({ status: 503 });
    expect(warn).toHaveBeenCalledExactlyOnceWith({
      event: 'facebook_connect_error', stage, reason: 'graph_request_rejected',
      httpStatus: 400, code: 190, error_subcode: 463, fbtrace_id: 'ExampleTrace123',
    });
  });

  it('logs callback denial and cookie mismatch without logging query or state values', async () => {
    const { service, config } = setup();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const authenticate = vi.fn();
    const controller = new FacebookOAuthController(service, config as never, { authenticate } as never);
    const response = { clearCookie: vi.fn(), redirect: vi.fn() };

    await controller.callback('private-code', 'private-state', 'access_denied', {
      query: { error_code: '200', error_description: 'private-code', fbtrace_id: 'https://example.invalid/?token=private' },
    } as never, response as never);
    await controller.callback('private-code', 'private-state', undefined, {
      cookies: { facebook_oauth_state: 'different-state' },
    } as never, response as never);

    expect(response.redirect.mock.calls.map(([url]) => new URL(url).searchParams.get('facebook'))).toEqual(['denied', 'error']);
    expect(authenticate).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({
      stage: 'oauth_callback', reason: 'authorization_denied', code: 200, fbtrace_id: null,
    }));
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({
      stage: 'state_validation', reason: 'missing_or_mismatched_state_cookie',
    }));
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private|different-state|https/);
  });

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
    findFirst.mockResolvedValue({ id: 'user-1', role: { name: 'CEO', permissions: [] } });
    await expect(service.complete('fixture-code', state, 'user-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(fetchMeta).not.toHaveBeenCalled();
  });

  it('refuses OAuth initiation for staff without a connection grant', async () => {
    const { service, findFirst } = setup('STAFF');
    findFirst.mockResolvedValue({ id: 'user-1', role: { name: 'STAFF', permissions: [] } });
    await expect(service.authorizationUrl('user-1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('continues CEO discovery after ownership conflicts and per-Page verification errors', async () => {
    const { service, fetchMeta, saveConnectedPage } = setup();
    const state = new URL(await service.authorizationUrl('user-1')).searchParams.get('state')!;
    fetchMeta.mockResolvedValueOnce(Response.json({ access_token: 'short' }))
      .mockResolvedValueOnce(Response.json({ access_token: 'long' }))
      .mockResolvedValueOnce(Response.json({ data: ['1', '2', '3'].map(id => ({
        id, name: 'Page', access_token: 'page-' + id,
      })) }));
    saveConnectedPage.mockRejectedValueOnce(new ConflictException())
      .mockRejectedValueOnce(new BadGatewayException());
    await expect(service.complete('fixture-code', state, 'user-1')).resolves.toEqual({
      connected: 1, failed: 2, userId: 'user-1',
    });
    expect(saveConnectedPage).toHaveBeenCalledTimes(3);
  });

  it('retries only Page discovery on code 2 and network loss', async () => {
    const { service, fetchMeta, saveConnectedPage } = setup();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const state = new URL(await service.authorizationUrl('user-1')).searchParams.get('state')!;
    fetchMeta.mockResolvedValueOnce(Response.json({ access_token: 'short' }))
      .mockResolvedValueOnce(Response.json({ access_token: 'long' }))
      .mockResolvedValueOnce(Response.json({ error: { code: 2 } }, { status: 500 }))
      .mockRejectedValueOnce(new Error('private network data'));
    await expect(service.complete('fixture-code', state, 'user-1')).resolves.toMatchObject({ connected: 1, failed: 0 });
    expect(fetchMeta.mock.calls.map(([url]) => url.pathname.split('/').at(-1))).toEqual([
      'access_token', 'access_token', 'accounts', 'accounts', 'accounts',
    ]);
    expect(saveConnectedPage).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private network data');
  });

  it.each([{}, { error: { code: 190 }, access_token: 'invalid' }])('rejects a failed long-lived exchange', async body => {
    const { service, fetchMeta, saveConnectedPage } = setup();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const state = new URL(await service.authorizationUrl('user-1')).searchParams.get('state')!;
    fetchMeta.mockResolvedValueOnce(Response.json({ access_token: 'short' }))
      .mockResolvedValueOnce(Response.json(body));
    await expect(service.complete('fixture-code', state, 'user-1')).rejects.toMatchObject({ status: 503 });
    expect(fetchMeta).toHaveBeenCalledTimes(2);
    expect(saveConnectedPage).not.toHaveBeenCalled();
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
