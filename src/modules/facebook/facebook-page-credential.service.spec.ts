import { randomBytes } from 'node:crypto';
import { BadGatewayException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { vi } from 'vitest';
import { FacebookPageCredentialService } from './facebook-page-credential.service.js';
import { encryptPageToken } from './facebook-token-crypto.js';

const key = randomBytes(32).toString('base64');
const approvedCompanyPage = { isActive: true, connectionStatus: 'APPROVED', merchantId: null };

function disconnectDatabase<T extends { facebookPage: object }>(prisma: T) {
  return {
    ...prisma,
    $transaction: async (change: (tx: unknown) => unknown) => change({
      ...prisma,
      $queryRaw: (_sql: TemplateStringsArray, id: string) => id === 'page-row' ? [{ id }] : [],
      user: { findFirst: async () => ({ id: 'staff-id', role: { name: 'STAFF' } }) },
    }),
  };
}

describe('FacebookPageCredentialService', () => {
  afterEach(() => vi.unstubAllGlobals());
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
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
    vi.stubGlobal('fetch', fetchMock);
    const config = {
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
    const config = { get: (name: string) => (name === 'FACEBOOK_TOKEN_ENCRYPTION_KEY' ? key : 'v26.0') };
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
