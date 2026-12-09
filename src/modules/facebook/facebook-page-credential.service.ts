import { BadGatewayException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserRoles } from '../../common/constants/role.constants.js';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma, type FacebookPage } from '../../generated/prisma/client.js';
import { canManagePage, isPageChatEnabled, isPageConnectRole, pageAccessSelect, requirePageActor, type PageActor } from './facebook-page-access.js';
import { decryptPageToken, encryptPageToken } from './facebook-token-crypto.js';

export const connectionRequestSelect = {
  id: true, metaPageId: true, name: true, isActive: true, merchantId: true,
  connectionStatus: true, reviewedById: true, reviewedAt: true, reviewNote: true,
  createdAt: true, updatedAt: true,
} satisfies Prisma.FacebookPageSelect;

const clearReview = { reviewedById: null, reviewedAt: null, reviewNote: null };

@Injectable()
export class FacebookPageCredentialService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async resolve(metaPageId: string, { requireStoredToken = false } = {}): Promise<string> {
    const page = await this.prisma.facebookPage.findUnique({
      where: { metaPageId },
      select: { ...pageAccessSelect, pageAccessTokenEncrypted: true },
    });
    if (page?.pageAccessTokenEncrypted && isPageChatEnabled(page)) {
      return decryptPageToken(page.pageAccessTokenEncrypted, this.encryptionKey());
    }
    if (requireStoredToken) {
      throw new ServiceUnavailableException(
        'Connect the selected Facebook Page before sending a Human Agent reply',
        { errorCode: 'FACEBOOK_PAGE_NOT_CONNECTED' },
      );
    }
    if (page && (!isPageChatEnabled(page) || page.merchantId !== null)) {
      throw new ServiceUnavailableException('This Facebook Page is not connected');
    }
    const storedCount = await this.prisma.facebookPage.count({
      where: { merchantId: null, pageAccessTokenEncrypted: { not: null } },
    });
    if (storedCount > 0) {
      throw new ServiceUnavailableException('This Facebook Page is not connected');
    }
    const legacy = this.config.get<string>('META_PAGE_ACCESS_TOKEN');
    if (!legacy) {
      throw new ServiceUnavailableException('Facebook Page messaging is not configured');
    }
    return legacy;
  }

  disconnect(pageId: string, userId: string) {
    return this.withLockedPage({ id: pageId }, async (tx, page) => {
      const actor = await requirePageActor(tx, userId);
      if (!page || !canManagePage(actor, page)) throw new NotFoundException('Facebook Page not found');
      if (page.isActive || page.pageAccessTokenEncrypted) {
        await this.removeSubscription(page, page.merchantId === null);
        await tx.facebookPage.update({
          where: { id: page.id }, data: { isActive: false, pageAccessTokenEncrypted: null },
        });
      }
      return { id: page.id, metaPageId: page.metaPageId, name: page.name, isActive: false };
    });
  }

  async saveConnectedPage(input: { metaPageId: string; name: string; accessToken: string }, connectingUser: PageActor) {
    const pageAccessTokenEncrypted = encryptPageToken(input.accessToken, this.encryptionKey());
    return this.withLockedPage({ metaPageId: input.metaPageId }, async (tx, page) => {
      const actor = await requirePageActor(tx, connectingUser.id);
      if (!isPageConnectRole(actor.role) || actor.role !== connectingUser.role) {
        throw new ForbiddenException('Facebook Page connection is no longer authorized');
      }
      const merchantId = actor.role === UserRoles.MERCHANT ? actor.id : null;
      if (page && page.merchantId !== merchantId) throw new ConflictException('Facebook Page is already registered');

      const data = { name: input.name, pageAccessTokenEncrypted };
      if (merchantId !== null) {
        if (page?.connectionStatus === 'APPROVED' && page.isActive) {
          throw new ConflictException('Disconnect the Facebook Page before reconnecting');
        }
        const pending = { ...data, ...clearReview, connectionStatus: 'PENDING', isActive: false } as const;
        if (page) await tx.facebookPage.update({ where: { id: page.id }, data: pending });
        else await tx.facebookPage.create({ data: { ...pending, merchantId, metaPageId: input.metaPageId } });
        return true;
      }

      // Reserve the unique Meta Page ID before subscribing, including on the first connection.
      const companyPage = page ?? await tx.facebookPage.create({
        data: { ...data, merchantId: null, metaPageId: input.metaPageId, connectionStatus: 'APPROVED' },
      });
      if (!await this.subscribe(input.metaPageId, input.accessToken)) return false;
      await tx.facebookPage.update({
        where: { id: companyPage.id }, data: { ...data, connectionStatus: 'APPROVED', isActive: true },
      });
      return true;
    });
  }

  review(pageId: string, userId: string, decision: 'APPROVED' | 'REJECTED', reviewNote?: string) {
    return this.withLockedPage({ id: pageId }, async (tx, page) => {
      const actor = await requirePageActor(tx, userId);
      if (actor.role !== UserRoles.CEO) throw new ForbiddenException('Only the CEO can review Page requests');
      if (!page || !page.merchantId) throw new NotFoundException('Facebook Page request not found');
      if (decision === 'APPROVED') {
        if (page.connectionStatus !== 'PENDING' || page.isActive || !page.pageAccessTokenEncrypted) {
          throw new ConflictException('Only pending Facebook Page requests with a credential can be approved');
        }
        const token = decryptPageToken(page.pageAccessTokenEncrypted, this.encryptionKey());
        if (!await this.subscribe(page.metaPageId, token)) {
          throw new BadGatewayException('Facebook could not subscribe this Page');
        }
      } else {
        if (page.connectionStatus === 'REJECTED') throw new ConflictException('Facebook Page request is already rejected');
        await this.removeSubscription(page);
      }
      return tx.facebookPage.update({
        where: { id: page.id },
        data: {
          connectionStatus: decision,
          isActive: decision === 'APPROVED',
          reviewedById: actor.id,
          reviewedAt: new Date(),
          reviewNote: reviewNote ?? null,
          ...(decision === 'REJECTED' ? { pageAccessTokenEncrypted: null } : {}),
        },
        select: connectionRequestSelect,
      });
    });
  }

  private async withLockedPage<T>(
    where: { id: string } | { metaPageId: string },
    change: (tx: Prisma.TransactionClient, page: FacebookPage | null) => Promise<T>,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Serialize credential changes and Graph calls for the same Page across API instances.
        const rows = 'id' in where
          ? await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM facebook_pages WHERE id = ${where.id} FOR UPDATE`
          : await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM facebook_pages WHERE metaPageId = ${where.metaPageId} FOR UPDATE`;
        return change(tx, rows.length ? await tx.facebookPage.findUnique({ where: { id: rows[0].id } }) : null);
      }, { isolationLevel: 'ReadCommitted', timeout: 20_000 });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) {
        throw new ConflictException('Facebook Page changed during this request. Retry the operation.');
      }
      throw error;
    }
  }

  private async removeSubscription(page: { metaPageId: string; pageAccessTokenEncrypted: string | null }, companyPage = false) {
    if (!page.pageAccessTokenEncrypted) return;
    const token = decryptPageToken(page.pageAccessTokenEncrypted, this.encryptionKey());
    if (companyPage) {
      await this.unsubscribe(page.metaPageId, token, true);
    } else if (await this.hasSubscription(page.metaPageId, token)) {
      const appToken = `${this.config.getOrThrow<string>('META_APP_ID')}|${this.config.getOrThrow<string>('META_APP_SECRET')}`;
      await this.unsubscribe(page.metaPageId, appToken);
    }
  }

  private async subscribe(metaPageId: string, accessToken: string) {
    const response = await this.subscriptionRequest(this.subscriptionUrl(metaPageId), accessToken, AbortSignal.timeout(5_000), {
      method: 'POST',
      body: JSON.stringify({ subscribed_fields: 'messages,messaging_postbacks' }),
    });
    const body = await response.json().catch(() => ({})) as { success?: boolean | string };
    return response.ok && (body?.success === true || body?.success === 'true');
  }

  private async hasSubscription(metaPageId: string, accessToken: string) {
    const appId = this.config.getOrThrow<string>('META_APP_ID');
    const signal = AbortSignal.timeout(5_000);
    const url = this.subscriptionUrl(metaPageId);
    url.searchParams.set('fields', 'id');
    for (let index = 0; index < 10; index += 1) {
      const response = await this.subscriptionRequest(url, accessToken, signal);
      const body = await response.json().catch(() => ({})) as {
        data?: Array<{ id?: string }>; paging?: { next?: string; cursors?: { after?: string } };
      };
      if (!response.ok || !Array.isArray(body?.data)) break;
      if (body.data.some(({ id }) => id === appId)) return true;
      if (!body.paging?.next) return false;
      if (!body.paging.cursors?.after) break;
      url.searchParams.set('after', body.paging.cursors.after);
    }
    throw new BadGatewayException('Facebook could not check this Page subscription');
  }

  private async unsubscribe(metaPageId: string, accessToken: string, companyPage = false) {
    const response = await this.subscriptionRequest(this.subscriptionUrl(metaPageId), accessToken, AbortSignal.timeout(5_000), { method: 'DELETE' });
    const body = await response.json().catch(() => ({})) as { success?: boolean | string; error?: { code?: number } };
    const succeeded = body?.success === true || body?.success === 'true';
    if (response.ok && succeeded) return;
    if (companyPage && (response.ok || succeeded || body?.error?.code === 100)) return;
    throw new BadGatewayException('Facebook could not unsubscribe this Page');
  }

  private subscriptionUrl(metaPageId: string) {
    const version = this.config.get<string>('FACEBOOK_GRAPH_VERSION') ?? 'v26.0';
    return new URL(`https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(metaPageId)}/subscribed_apps`);
  }

  private async subscriptionRequest(url: URL, token: string, signal: AbortSignal, init?: RequestInit) {
    try {
      return await fetch(url.toString(), {
        ...init, signal, redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
      });
    } catch {
      throw new BadGatewayException('Facebook Page subscription request failed');
    }
  }

  private encryptionKey() {
    const key = this.config.get<string>('FACEBOOK_TOKEN_ENCRYPTION_KEY');
    if (!key) {
      throw new ServiceUnavailableException('FACEBOOK_TOKEN_ENCRYPTION_KEY is not configured');
    }
    return key;
  }
}
