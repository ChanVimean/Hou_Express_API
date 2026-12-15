import { randomBytes } from 'node:crypto';
import { BadGatewayException, Logger, NotFoundException, ServiceUnavailableException, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import { FacebookPostsQueryDto } from './dto/facebook-posts-query.dto.js';
import { FacebookPageCredentialService } from '../pages/facebook-page-credential.service.js';
import { FacebookPostsService } from './facebook-posts.service.js';
import { encryptPageToken } from '../pages/facebook-token-crypto.js';

const key = randomBytes(32).toString('base64');
const token = 'private-page-credential';
const unsafe = 'https://graph.facebook.com/?access_token=' + token;

function setup(role = 'MERCHANT') {
  const db = {
    user: { findFirst: async () => ({ id: 'actor', role: { name: role } }) },
    facebookPage: {
      findFirst: vi.fn().mockResolvedValue({ metaPageId: '123' }),
      findUnique: vi.fn().mockResolvedValue({
        isActive: true, connectionStatus: 'APPROVED', merchantId: 'actor',
        pageAccessTokenEncrypted: encryptPageToken(token, key),
      }),
    },
  };
  const config = new ConfigService({
    FACEBOOK_GRAPH_VERSION: 'v26.0', FACEBOOK_TOKEN_ENCRYPTION_KEY: key, META_PAGE_ACCESS_TOKEN: 'legacy',
  });
  const service = new FacebookPostsService(db as never, config, new FacebookPageCredentialService(db as never, config));
  const graph = vi.fn();
  vi.stubGlobal('fetch', graph);
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  const list = () => service.findAll('local-id', 'actor', { limit: 2, after: 'opaque+cursor==' });
  return { list, db, graph, warn };
}

describe('Facebook Page posts', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uses only the selected encrypted credential and maps posts without Graph URLs or nested data', async () => {
    const { list, db, graph, warn } = setup();
    graph.mockResolvedValue(Response.json({
      data: [{
        id: '123_1', message: 'Hello', full_picture: 'https://example.org/img', permalink_url: 'https://facebook.com/posts/1',
        created_time: '2026-12-12T00:00:00+0000', comments: { data: [unsafe], summary: { total_count: 0 } },
      }, { id: '123_2', full_picture: unsafe, message: token, access_token: token }],
      paging: { next: unsafe, cursors: { after: 'next==' } },
    }));
    expect(await list()).toEqual({
      data: [{
        id: '123_1', message: 'Hello', imageUrl: 'https://example.org/img', permalink: 'https://facebook.com/posts/1',
        createdTime: '2026-12-12T00:00:00+0000', commentCount: 0,
      }, { id: '123_2', message: null, imageUrl: null, permalink: null, createdTime: null, commentCount: null }],
      paging: { nextCursor: 'next==', hasMore: true },
    });
    expect(db.facebookPage.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { metaPageId: '123' } }));
    const [url, init] = graph.mock.calls[0];
    expect(url.origin + url.pathname).toBe('https://graph.facebook.com/v26.0/123/posts');
    expect(url.searchParams.get('after')).toBe('opaque+cursor==');
    expect(url.searchParams.get('limit')).toBe('2');
    expect(url.href).not.toContain(token);
    expect(init).toMatchObject({ headers: { Authorization: 'Bearer ' + token }, redirect: 'error' });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([['STAFF', null], ['MERCHANT', 'actor']])('scopes %s lookups before accessing credentials', async (role, merchantId) => {
    const { list, db, graph } = setup(role!);
    db.facebookPage.findFirst.mockResolvedValue(null);
    await expect(list()).rejects.toThrow(NotFoundException);
    expect(db.facebookPage.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'local-id', isActive: true, connectionStatus: 'APPROVED', merchantId },
    }));
    expect(db.facebookPage.findUnique).not.toHaveBeenCalled();
    expect(graph).not.toHaveBeenCalled();
  });

  it('rejects a disconnected Page without falling back to the environment token', async () => {
    const { list, db, graph } = setup();
    db.facebookPage.findUnique.mockResolvedValue(null);
    await expect(list()).rejects.toThrow(ServiceUnavailableException);
    expect(graph).not.toHaveBeenCalled();
  });

  it('retries without comment counts and ignores cursors when no next link exists', async () => {
    const { list, graph, warn } = setup();
    const fields: string[] = [];
    graph.mockImplementation(async (url: URL) => {
      fields.push(url.searchParams.get('fields')!);
      return fields.length === 1 ? Response.json({ error: { code: 10, message: unsafe } }, { status: 400 })
        : Response.json({ data: [{ id: '123_3' }], paging: { cursors: { after: 'end' } } });
    });
    expect(await list()).toMatchObject({ data: [{ commentCount: null }], paging: { hasMore: false, nextCursor: null } });
    expect(fields).toEqual([expect.stringContaining('comments.limit(0).summary(true)'), expect.not.stringContaining('comments')]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(token);
  });

  it('returns an empty list for an empty Page', async () => {
    const { list, graph } = setup();
    graph.mockResolvedValue(Response.json({ data: [] }));
    expect(await list()).toEqual({ data: [], paging: { nextCursor: null, hasMore: false } });
  });

  it('sanitizes invalid token failures without retrying', async () => {
    const { list, graph, warn } = setup();
    graph.mockResolvedValue(Response.json({
      error: { code: 190, error_subcode: 463, message: unsafe, fbtrace_id: token },
    }, { status: 400 }));
    await expect(list()).rejects.toThrow('Reconnect this Facebook Page');
    expect(graph).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      code: 190, error_subcode: 463, httpStatus: 400, fbtrace_id: null,
    }));
    expect(JSON.stringify(warn.mock.calls)).not.toContain(token);
  });

  it('does not expose transport errors', async () => {
    const { list, graph, warn } = setup();
    graph.mockRejectedValue(new Error(unsafe));
    await expect(list()).rejects.toThrow(BadGatewayException);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(token);
  });

  it('validates limits and opaque cursors through the global pipe settings', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    const parse = (value: object) => pipe.transform(value, { type: 'query', metatype: FacebookPostsQueryDto });
    expect(await parse({})).toMatchObject({ limit: 25 });
    expect(await parse({ limit: '5' })).toMatchObject({ limit: 5 });
    for (const input of [{ limit: '0' }, { limit: '101' }, { after: unsafe }, { access_token: token }]) {
      await expect(parse(input)).rejects.toThrow('Bad Request');
    }
  });
});
