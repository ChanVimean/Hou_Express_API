import { randomBytes } from 'node:crypto';
import { BadGatewayException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { vi } from 'vitest';
import { FacebookPagePermissions } from '../../../common/constants/permission.constants.js';
import { FacebookPageCredentialService } from './facebook-page-credential.service.js';
import { encryptPageToken } from './facebook-token-crypto.js';

const key = randomBytes(32).toString('base64');
const approvedCompanyPage = { isActive: true, connectionStatus: 'APPROVED', merchantId: null };

function disconnectDatabase<T extends { facebookPage: object }>(prisma: T, role = 'STAFF') {
  return {
    ...prisma,
    $transaction: async (change: (tx: unknown) => unknown) => change({
      ...prisma,
      $queryRaw: (_sql: TemplateStringsArray, id: string) => id === 'page-row' ? [{ id }] : [],
      user: { findFirst: async () => ({ id: 'staff-id', role: { name: role, permissions: Object.values(FacebookPagePermissions).map(slug => ({ permission: { slug } })) } }) },
    }),
  };
}

describe('FacebookPageCredentialService', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('logs sanitized subscription POST and credential persistence failures', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const actor = { id: 'staff-id', role: 'CEO' };
    const input = { metaPageId: '123', name: 'Page', accessToken: 'private-page-token' };
    const config = { get: (name: string) => name === 'FACEBOOK_TOKEN_ENCRYPTION_KEY' ? key : 'v26.0' };
    const create = vi.fn().mockResolvedValue({ id: 'page-row' });
    const db = disconnectDatabase({ facebookPage: { create } }, actor.role);
    const service = new FacebookPageCredentialService(db as never, config as never);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      error: { code: 10, error_subcode: 42, message: input.accessToken, fbtrace_id: 'https://example.invalid/?token=private' },
    }, { status: 400 })));

    await expect(service.saveConnectedPage(input, actor)).rejects.toThrow('Facebook Page authorization failed');
    create.mockRejectedValueOnce(new Error(input.accessToken));
    await expect(service.saveConnectedPage(input, actor)).rejects.toBeInstanceOf(Error);
    expect(warn.mock.calls).toEqual([[{
      event: 'facebook_connect_error', stage: 'page_subscription', reason: 'subscription_not_confirmed',
      httpStatus: 400, code: 10, error_subcode: 42, fbtrace_id: null, metaPageId: '123',
    }], [{
      event: 'facebook_connect_error', stage: 'page_credential_persistence', reason: 'credential_save_failed',
      httpStatus: null, code: null, error_subcode: null, fbtrace_id: null, metaPageId: '123',
    }]]);
  });

  it.each(['company connection', 'merchant approval'])('subscribes to feed and Messenger fields on %s', async (flow) => {
    const merchant = flow === 'merchant approval';
    const actor = { id: 'staff-id', role: 'CEO' };
    const facebookPage = {
      findUnique: async () => ({
        id: 'page-row', metaPageId: '123', merchantId: 'merchant-id',
        isActive: false, connectionStatus: 'PENDING', pageAccessTokenEncrypted: encryptPageToken('page-token', key),
      }),
      create: vi.fn().mockResolvedValue({ id: 'page-row' }),
      update: vi.fn(),
    };
    const db = disconnectDatabase({ facebookPage }, actor.role);
    const config = {
      get: (name: string) => name === 'FACEBOOK_TOKEN_ENCRYPTION_KEY' ? key : 'v26.0',
      getOrThrow: () => 'app-id',
    };
    const service = new FacebookPageCredentialService(db as never, config as never);
    const graph = vi.fn().mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'app-id', subscribed_fields: ['feed', 'messages', 'messaging_postbacks', 'standby'] }] }));
    vi.stubGlobal('fetch', graph);

    if (merchant) {
      await service.review('page-row', actor.id, 'APPROVED');
    } else {
      await expect(service.saveConnectedPage({ metaPageId: '123', name: 'Page', accessToken: 'page-token' }, actor))
        .resolves.toBe(true);
    }

    expect(graph).toHaveBeenCalledTimes(2);
    expect(graph).toHaveBeenNthCalledWith(1,
      'https://graph.facebook.com/v26.0/123/subscribed_apps',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ subscribed_fields: 'messages,messaging_postbacks,feed,standby' }),
        headers: expect.objectContaining({ Authorization: 'Bearer page-token' }),
      }),
    );
    expect(facebookPage.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ connectionStatus: 'APPROVED', isActive: true }),
    }));
  });

  describe('disconnect diagnostics', () => {
    const unsafe = 'Authorization: Bearer page-private https://example.invalid/?access_token=123|app-private&client_secret=hidden';

    function setup(merchant = false) {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const update = vi.fn();
      const facebookPage = {
        findUnique: async () => ({
          ...approvedCompanyPage, id: 'page-row', metaPageId: '456', merchantId: merchant ? 'staff-id' : null,
          pageAccessTokenEncrypted: encryptPageToken('page-private', key),
        }),
        update,
      };
      const config = {
        get: (name: string) => name === 'FACEBOOK_TOKEN_ENCRYPTION_KEY' ? key : 'v26.0',
        getOrThrow: (name: string) => name === 'META_APP_ID' ? '123' : 'app-private',
      };
      const db = disconnectDatabase({ facebookPage }, merchant ? 'MERCHANT' : 'STAFF');
      const service = new FacebookPageCredentialService(db as never, config as never);
      return { warn, fetchMock, update, disconnect: () => service.disconnect('page-row', 'staff-id') };
    }

    it('logs only safe fields when a merchant Page subscription check fails', async () => {
      const { warn, fetchMock, update, disconnect } = setup(true);
      fetchMock.mockResolvedValue(Response.json({
        error: { code: 190, error_subcode: 463, message: 'Session expired ' + unsafe, fbtrace_id: 'Trace_1-2', extra: unsafe },
      }, { status: 400 }));
      await expect(disconnect()).rejects.toThrow('Facebook Page authorization failed');
      expect(update).not.toHaveBeenCalled();
      expect(warn.mock.calls).toEqual([[{
        event: 'facebook_subscription_error', metaPageId: '456', ownership: 'merchant',
        operation: 'check_subscription', tokenType: 'Page', httpStatus: 400, code: 190,
        error_subcode: 463, message: 'Token or session expired', fbtrace_id: 'Trace_1-2',
      }]]);
    });

    it('logs an App token DELETE failure without raw messages or malformed metadata', async () => {
      const { warn, fetchMock, update, disconnect } = setup(true);
      fetchMock.mockResolvedValueOnce(Response.json({ data: [{ id: '123' }] }))
        .mockResolvedValueOnce(Response.json({ error: {
          code: 200, message: 'Missing permission ' + unsafe, error_subcode: unsafe, fbtrace_id: unsafe,
        } }, { status: 403 }));
      await expect(disconnect()).rejects.toThrow('Facebook app authorization failed');
      expect(update).not.toHaveBeenCalled();
      expect(warn.mock.calls).toEqual([[{
        event: 'facebook_subscription_error', metaPageId: '456', ownership: 'merchant',
        operation: 'unsubscribe', tokenType: 'App', httpStatus: 403, code: 200,
        error_subcode: null, message: 'Permission error', fbtrace_id: null,
      }]]);
    });

    it.each([[400, 100], [200, 190]])('rejects company provider errors (HTTP %i, code %i)', async (status, code) => {
      const { warn, fetchMock, update, disconnect } = setup();
      fetchMock.mockResolvedValueOnce(Response.json({ data: [{ id: '123' }] }))
        .mockResolvedValueOnce(Response.json({ error: { code, message: unsafe } }, { status }));
      await expect(disconnect()).rejects.toThrow(BadGatewayException);
      expect(update).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        ownership: 'company', operation: 'unsubscribe', tokenType: 'Page', httpStatus: status, code,
      }));
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private|Authorization|https|hidden/);
    });

    it('confirms an already removed company subscription without another DELETE', async () => {
      const { fetchMock, update, disconnect } = setup();
      fetchMock.mockResolvedValueOnce(Response.json({ data: [{ id: 'other' }] }));
      await expect(disconnect()).resolves.toMatchObject({ isActive: false });
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(update).toHaveBeenCalledOnce();
    });

    it('omits transport exception details and preserves the gateway error', async () => {
      const { warn, fetchMock, disconnect } = setup();
      fetchMock.mockRejectedValue(new Error(unsafe));
      await expect(disconnect()).rejects.toThrow('Facebook Page subscription request failed');
      expect(warn).toHaveBeenCalledTimes(3);
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({
        operation: 'check_subscription', httpStatus: null, code: null, message: 'Subscription request failed',
      }));
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private|Authorization|https|hidden/);
    });

    it('logs incomplete pagination without exposing the next URL', async () => {
      const { warn, fetchMock, disconnect } = setup(true);
      fetchMock.mockResolvedValue(Response.json({ data: [], paging: { next: unsafe } }));
      await expect(disconnect()).rejects.toThrow('Facebook could not check this Page subscription');
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        operation: 'check_subscription', httpStatus: 200, message: 'Incomplete subscription pagination',
      }));
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private|Authorization|https|hidden/);
    });

    it('does not warn on successful checks and removals', async () => {
      const { warn, fetchMock, disconnect } = setup(true);
      fetchMock.mockResolvedValueOnce(Response.json({ data: [{ id: '123' }] }))
        .mockResolvedValueOnce(Response.json({ success: true }))
        .mockResolvedValueOnce(Response.json({ data: [] }));
      await disconnect();
      expect(warn).not.toHaveBeenCalled();
    });

    it.each([false, true])('confirms a code 2 DELETE took effect without retrying (merchant=%s)', async merchant => {
      const { fetchMock, update, disconnect } = setup(merchant);
      fetchMock.mockResolvedValueOnce(Response.json({ data: [{ id: '123' }] }));
      fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 2 } }, { status: 500 }))
        .mockResolvedValueOnce(Response.json({ data: [{ id: 'another-app' }] }));
      await expect(disconnect()).resolves.toMatchObject({ isActive: false });
      expect(fetchMock.mock.calls.filter(([, init]) => init.method === 'DELETE')).toHaveLength(1);
      expect(fetchMock.mock.calls.at(-1)?.[1].headers.Authorization).toBe('Bearer page-private');
      expect(update).toHaveBeenCalledOnce();
    });

    it('retries DELETE with the App token, then confirms removal across pages', async () => {
      const { fetchMock, update, disconnect } = setup(true);
      const subscribed = () => Response.json({ data: [{ id: '123' }] });
      fetchMock.mockResolvedValueOnce(subscribed())
        .mockResolvedValueOnce(Response.json({ error: { code: 2 } }, { status: 500 }))
        .mockResolvedValueOnce(subscribed())
        .mockResolvedValueOnce(Response.json({ success: true }))
        .mockResolvedValueOnce(Response.json({ data: [], paging: { next: 'opaque', cursors: { after: 'cursor' } } }))
        .mockResolvedValueOnce(Response.json({ data: [] }));
      await expect(disconnect()).resolves.toMatchObject({ isActive: false });
      expect(fetchMock.mock.calls.map(([, init]) => [init.method ?? 'GET', init.headers.Authorization])).toEqual([
        ['GET', 'Bearer page-private'], ['DELETE', 'Bearer 123|app-private'], ['GET', 'Bearer page-private'],
        ['DELETE', 'Bearer 123|app-private'], ['GET', 'Bearer page-private'], ['GET', 'Bearer page-private'],
      ]);
      expect(new URL(fetchMock.mock.calls.at(-1)![0]).searchParams.get('after')).toBe('cursor');
      expect(update).toHaveBeenCalledOnce();
    });

    it('keeps the credential when the DELETE retry reports success but verification fails', async () => {
      const { fetchMock, update, disconnect } = setup();
      fetchMock.mockResolvedValueOnce(Response.json({ data: [{ id: '123' }] }))
        .mockResolvedValueOnce(Response.json({ error: { code: 2 } }, { status: 500 }))
        .mockResolvedValueOnce(Response.json({ data: [{ id: '123' }] }))
        .mockResolvedValueOnce(Response.json({ success: true }))
        .mockResolvedValueOnce(Response.json({ data: [], error: { code: 2 } }));
      await expect(disconnect()).rejects.toThrow(BadGatewayException);
      expect(fetchMock).toHaveBeenCalledTimes(5);
      expect(update).not.toHaveBeenCalled();
    });

    it('uses the Page token to confirm a lost company DELETE response', async () => {
      const { fetchMock, update, disconnect, warn } = setup();
      fetchMock.mockResolvedValueOnce(Response.json({ data: [{ id: '123' }] }))
        .mockRejectedValueOnce(new Error(unsafe))
        .mockResolvedValueOnce(Response.json({ data: [] }));
      await expect(disconnect()).resolves.toMatchObject({ isActive: false });
      expect(fetchMock.mock.calls.map(([, init]) => init.method ?? 'GET')).toEqual(['GET', 'DELETE', 'GET']);
      expect(fetchMock.mock.calls.every(([, init]) => init.headers.Authorization === 'Bearer page-private')).toBe(true);
      expect(update).toHaveBeenCalledOnce();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('private');
    });

    it('keeps merchant credentials after an acknowledged DELETE if the app remains subscribed', async () => {
      const { fetchMock, update, disconnect } = setup(true);
      fetchMock.mockImplementation(async (_url, init) => init.method === 'DELETE'
        ? Response.json({ success: true })
        : Response.json({ data: [{ id: '123' }] }));
      await expect(disconnect()).rejects.toThrow('Facebook could not unsubscribe');
      expect(fetchMock.mock.calls.map(([, init]) => init.method ?? 'GET')).toEqual(['GET', 'DELETE', 'GET', 'GET', 'GET']);
      expect(update).not.toHaveBeenCalled();
    });

    it('retries transient reads without deleting when the app is already absent', async () => {
      const { fetchMock, update, disconnect } = setup(true);
      fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 2 } }, { status: 500 }))
        .mockResolvedValueOnce(Response.json({ data: [] }));
      await disconnect();
      expect(fetchMock.mock.calls.map(([, init]) => init.method ?? 'GET')).toEqual(['GET', 'GET']);
      expect(update).toHaveBeenCalledOnce();
    });

    it('does not clear credentials when pagination is malformed', async () => {
      const { fetchMock, update, disconnect } = setup();
      fetchMock.mockResolvedValueOnce(Response.json({ data: [], paging: { next: false } }));
      await expect(disconnect()).rejects.toThrow(BadGatewayException);
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('subscription recovery', () => {
    const fields = ['messages', 'messaging_postbacks', 'feed', 'standby'];
    const transient = () => Response.json({ error: { code: 2 } }, { status: 500 });

    function setupConnect(merchant = false) {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      const graph = vi.fn();
      vi.stubGlobal('fetch', graph);
      const actor = { id: 'staff-id', role: 'CEO' };
      const update = vi.fn().mockResolvedValue({ isActive: true });
      const facebookPage = {
        findUnique: async () => ({
          id: 'page-row', metaPageId: '123', merchantId: 'merchant-id', isActive: false,
          connectionStatus: 'PENDING', pageAccessTokenEncrypted: encryptPageToken('page-token', key),
        }),
        create: vi.fn().mockResolvedValue({ id: 'page-row' }),
        update,
      };
      const db = disconnectDatabase({ facebookPage }, actor.role);
      const config = {
        get: (name: string) => name === 'FACEBOOK_TOKEN_ENCRYPTION_KEY' ? key : 'v26.0',
        getOrThrow: () => 'app-id',
      };
      const service = new FacebookPageCredentialService(db as never, config as never);
      const connect = () => merchant
        ? service.review('page-row', actor.id, 'APPROVED')
        : service.saveConnectedPage({ metaPageId: '123', name: 'Page', accessToken: 'page-token' }, actor);
      return { connect, graph, update };
    }

    it('accepts a code 2 POST when the correct app already has every required field', async () => {
      const { connect, graph, update } = setupConnect(true);
      graph.mockResolvedValueOnce(transient())
        .mockResolvedValueOnce(Response.json({ data: [{ id: 'app-id', subscribed_fields: fields }] }));
      await expect(connect()).resolves.toEqual({ isActive: true });
      expect(graph).toHaveBeenCalledTimes(2);
      expect(new URL(graph.mock.calls[1][0]).searchParams.get('fields')).toBe('id,subscribed_fields');
      expect(update).toHaveBeenCalledOnce();
    });

    it.each(['feed', 'standby'])('retries when another app has the full fields but this app lacks %s', async missing => {
      const { connect, graph, update } = setupConnect();
      graph.mockResolvedValueOnce(transient())
        .mockResolvedValueOnce(Response.json({ data: [
          { id: 'other-app', subscribed_fields: fields },
          { id: 'app-id', subscribed_fields: fields.filter(field => field !== missing) },
        ] }))
        .mockResolvedValueOnce(Response.json({ success: true }))
        .mockResolvedValueOnce(Response.json({ data: [{ id: 'app-id', subscribed_fields: fields }] }));
      await expect(connect()).resolves.toBe(true);
      expect(graph.mock.calls.map(([, init]) => init.method ?? 'GET')).toEqual(['POST', 'GET', 'POST', 'GET']);
      expect(update).toHaveBeenCalledOnce();
    });

    it('stops after two retries when code 2 persists', async () => {
      const { connect, graph, update } = setupConnect();
      graph.mockImplementation(async (_url, init) => init.method === 'POST' ? transient() : Response.json({ data: [] }));
      await expect(connect()).resolves.toBe(false);
      expect(graph.mock.calls.map(([, init]) => init.method ?? 'GET')).toEqual(['POST', 'GET', 'POST', 'GET', 'POST', 'GET']);
      expect(update).not.toHaveBeenCalled();
    });

    it('blocks approval when the app is listed but its subscribed fields cannot be confirmed', async () => {
      const { connect, graph, update } = setupConnect(true);
      graph.mockResolvedValueOnce(transient())
        .mockResolvedValueOnce(Response.json({ data: [{ id: 'app-id' }] }));
      await expect(connect()).rejects.toThrow('Facebook could not check this Page subscription');
      expect(graph).toHaveBeenCalledTimes(2);
      expect(update).not.toHaveBeenCalled();
    });

    it('leaves a CEO connection inactive when a successful POST never yields feed for this app', async () => {
      const { connect, graph, update } = setupConnect();
      graph.mockResolvedValueOnce(Response.json({ success: true }))
        .mockImplementation(async () => Response.json({ data: [
          { id: 'app-id', subscribed_fields: fields.slice(0, 2) },
          { id: 'other-app', subscribed_fields: fields },
        ] }));
      await expect(connect()).resolves.toBe(false);
      expect(graph.mock.calls.map(([, init]) => init.method ?? 'GET')).toEqual(['POST', 'GET', 'GET', 'GET']);
      expect(update).not.toHaveBeenCalled();
    });

    it('allows delayed verification of an approved merchant without repeating POST', async () => {
      const { connect, graph, update } = setupConnect(true);
      graph.mockResolvedValueOnce(Response.json({ success: true }))
        .mockResolvedValueOnce(Response.json({ data: [] }))
        .mockResolvedValueOnce(Response.json({ data: [{ id: 'app-id', subscribed_fields: fields }] }));
      await expect(connect()).resolves.toEqual({ isActive: true });
      expect(graph.mock.calls.map(([, init]) => init.method ?? 'GET')).toEqual(['POST', 'GET', 'GET']);
      expect(update).toHaveBeenCalledOnce();
    });

    it('checks state before repeating a timed-out POST', async () => {
      const { connect, graph } = setupConnect();
      graph.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'))
        .mockResolvedValueOnce(Response.json({ data: [] }))
        .mockResolvedValueOnce(Response.json({ success: true }))
        .mockResolvedValueOnce(Response.json({ data: [{ id: 'app-id', subscribed_fields: fields }] }));
      await expect(connect()).resolves.toBe(true);
      expect(graph.mock.calls.map(([, init]) => init.method ?? 'GET')).toEqual(['POST', 'GET', 'POST', 'GET']);
    });

    it('reserves transaction time for local work and stops when the shared deadline expires', async () => {
      const { connect, graph, update } = setupConnect();
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      const deadline = new AbortController();
      const timers = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => ms === 18_000 ? deadline.signal : timeout(ms));
      graph.mockImplementationOnce(async () => {
        deadline.abort();
        return transient();
      });
      await expect(connect()).rejects.toThrow(BadGatewayException);
      expect(timers).toHaveBeenCalledWith(5_000);
      expect(timers).toHaveBeenCalledWith(18_000);
      expect(graph).toHaveBeenCalledOnce();
      expect(update).not.toHaveBeenCalled();
    });
  });
  it('uses the stored token for the requested page', async () => {
    const prisma = {
      facebookPage: {
        findUnique: async () => ({ ...approvedCompanyPage, pageAccessTokenEncrypted: encryptPageToken('page-token', key) }),
        count: async () => 1,
      },
    };
    const config = { get: (name: string) => (name === 'FACEBOOK_TOKEN_ENCRYPTION_KEY' ? key : 'legacy-token') };
    const service = new FacebookPageCredentialService(prisma as never, config as never);
    await expect(service.resolve('page-1')).resolves.toBe('page-token');
  });

  it('keeps the environment token only while no page token is stored', async () => {
    const prisma = {
      facebookPage: {
        findUnique: async () => null,
        count: async () => 0,
      },
    };
    const config = { get: (name: string) => (name === 'META_PAGE_ACCESS_TOKEN' ? 'legacy-token' : undefined) };
    const service = new FacebookPageCredentialService(prisma as never, config as never);
    await expect(service.resolve('page-1')).resolves.toBe('legacy-token');
  });

  it('does not reuse another page token through the environment fallback', async () => {
    const prisma = {
      facebookPage: {
        findUnique: async () => null,
        count: async () => 1,
      },
    };
    const config = { get: () => 'legacy-token' };
    const service = new FacebookPageCredentialService(prisma as never, config as never);
    await expect(service.resolve('page-2')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('does not use the environment token for a disconnected page', async () => {
    const prisma = {
      facebookPage: {
        findUnique: async () => ({ pageAccessTokenEncrypted: null, isActive: false }),
        count: async () => 0,
      },
    };
    const config = { get: () => 'legacy-token' };
    const service = new FacebookPageCredentialService(prisma as never, config as never);
    await expect(service.resolve('page-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('unsubscribes the selected page and clears its stored credential', async () => {
    const updates: unknown[] = [];
    const prisma = {
      facebookPage: {
        findUnique: async () => ({
          id: 'page-row',
          metaPageId: 'meta-1',
          name: 'Page',
          ...approvedCompanyPage,
          pageAccessTokenEncrypted: encryptPageToken('page-token', key),
        }),
        update: async (input: unknown) => {
          updates.push(input);
        },
      },
    };
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ data: [{ id: 'app-id' }] }))
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ data: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const config = {
      getOrThrow: () => 'app-id',
      get: (name: string) => (name === 'FACEBOOK_TOKEN_ENCRYPTION_KEY' ? key : 'v26.0'),
    };
    const service = new FacebookPageCredentialService(disconnectDatabase(prisma) as never, config as never);

    await expect(service.disconnect('page-row', 'staff-id')).resolves.toEqual({
      id: 'page-row',
      metaPageId: 'meta-1',
      name: 'Page',
      isActive: false,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://graph.facebook.com/v26.0/meta-1/subscribed_apps',
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(updates[0]).toMatchObject({
      where: { id: 'page-row' },
      data: { isActive: false, pageAccessTokenEncrypted: null },
    });
    vi.unstubAllGlobals();
  });

  it('keeps the stored credential when Meta refuses to unsubscribe', async () => {
    const update = vi.fn();
    const prisma = {
      facebookPage: {
        findUnique: async () => ({
          id: 'page-row',
          metaPageId: 'meta-1',
          name: 'Page',
          ...approvedCompanyPage,
          pageAccessTokenEncrypted: encryptPageToken('page-token', key),
        }),
        update,
      },
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ error: { code: 190, message: 'Invalid token' } }),
    }));
    const config = { getOrThrow: () => 'app-id', get: (name: string) => (name === 'FACEBOOK_TOKEN_ENCRYPTION_KEY' ? key : 'v26.0') };
    const service = new FacebookPageCredentialService(disconnectDatabase(prisma) as never, config as never);

    await expect(service.disconnect('page-row', 'staff-id')).rejects.toBeInstanceOf(BadGatewayException);
    expect(update).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('accepts a repeated disconnect without calling Meta again', async () => {
    const prisma = {
      facebookPage: {
        findUnique: async ({ where }: { where: { id: string } }) => where.id === 'page-row'
          ? {
              id: 'page-row',
              metaPageId: 'meta-1',
              name: 'Page',
              ...approvedCompanyPage,
              isActive: false,
              pageAccessTokenEncrypted: null,
            }
          : null,
      },
    };
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const service = new FacebookPageCredentialService(disconnectDatabase(prisma) as never, { get: () => undefined } as never);

    await expect(service.disconnect('page-row', 'staff-id')).resolves.toMatchObject({ isActive: false });
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(service.disconnect('missing', 'staff-id')).rejects.toBeInstanceOf(NotFoundException);
    vi.unstubAllGlobals();
  });
});
