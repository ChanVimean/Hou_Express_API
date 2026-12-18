import { BadGatewayException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { setTimeout as delay } from 'node:timers/promises';
import { UserRoles } from '../../../common/constants/role.constants.js';
import { FacebookPagePermissions } from '../../../common/constants/permission.constants.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { Prisma, type FacebookPage } from '../../../generated/prisma/client.js';
import { logConnectFailure } from '../facebook-connect-diagnostics.js';
import { canManagePage, isPageChatEnabled, pageAccessSelect, pageConnectionOwner, requirePagePermissionActor, type PageActor } from './facebook-page-access.js';
import { decryptPageToken, encryptPageToken } from './facebook-token-crypto.js';

export const connectionRequestSelect = {
  id: true, metaPageId: true, name: true, isActive: true, merchantId: true,
  connectionStatus: true, reviewedById: true, reviewedAt: true, reviewNote: true,
  createdAt: true, updatedAt: true,
} satisfies Prisma.FacebookPageSelect;

const clearReview = { reviewedById: null, reviewedAt: null, reviewNote: null };
const subscribedFields = ['messages', 'messaging_postbacks', 'feed', 'standby'];
const graphRequestTimeout = 5_000;
const transactionTimeout = 20_000;
const retryDelays = [250, 500];

type SubscriptionContext = {
  metaPageId: string;
  ownership: 'company' | 'merchant';
  operation: 'check_subscription' | 'unsubscribe';
  tokenType: 'Page' | 'App';
};

type MetaError = { code?: number; error_subcode?: number; message?: string; fbtrace_id?: string };
type AppSubscription = { id: string; subscribed_fields?: string[] };
type MutationResult = 'acknowledged' | 'transient' | 'failure';
type MutationBody = { success?: boolean | string; error?: MetaError };

function mutationResult(response: Response, body: MutationBody | null): MutationResult {
  if (response.status === 500 && body?.error?.code === 2) return 'transient';
  if (!response.ok || body?.error) return 'failure';
  if (body === null) return 'transient';
  return body.success === true || body.success === 'true' ? 'acknowledged' : 'failure';
}

function hasRequiredFields(app: AppSubscription | null) {
  return app !== null && subscribedFields.every(field => app.subscribed_fields?.includes(field));
}

function checkAuthorization(error: MetaError | undefined, tokenType: 'Page' | 'App') {
  if (error?.code === 190 || error?.code === 10 || error?.code === 200) {
    throw new BadGatewayException(tokenType === 'Page'
      ? 'Facebook Page authorization failed. Reconnect the Page and grant the required permissions.'
      : 'Facebook app authorization failed. Check the app credentials and permissions.');
  }
}

// Graph messages can echo credentials or entire requests. Emit only fixed descriptions.
function safeMessage(error: MetaError | undefined, fallback: string) {
  const message = typeof error?.message === 'string' ? error.message : '';
  if (/expired/i.test(message)) return 'Token or session expired';
  if (/permission/i.test(message)) return 'Permission error';
  if (error?.code === 190 || /invalid (access )?token/i.test(message)) return 'Invalid access token';
  if (error?.code === 100) return 'Invalid parameter';
  return fallback;
}

@Injectable()
export class FacebookPageCredentialService {
  private readonly logger = new Logger(FacebookPageCredentialService.name);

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
    return this.withLockedPage({ id: pageId }, async (tx, page, deadline) => {
      const actor = await requirePagePermissionActor(tx, userId);
      if (!actor.grants.has(FacebookPagePermissions.disconnect)) {
        throw new ForbiddenException('Facebook Page disconnect is not authorized');
      }
      if (!page || !canManagePage(actor, page)) throw new NotFoundException('Facebook Page not found');
      if (page.isActive || page.pageAccessTokenEncrypted) {
        await this.removeSubscription(page, deadline, page.merchantId === null);
        await tx.facebookPage.update({
          where: { id: page.id }, data: { isActive: false, pageAccessTokenEncrypted: null },
        });
      }
      return { id: page.id, metaPageId: page.metaPageId, name: page.name, isActive: false };
    });
  }

  async saveConnectedPage(input: { metaPageId: string; name: string; accessToken: string }, connectingUser: PageActor) {
    let subscribing = false;
    try {
      const pageAccessTokenEncrypted = encryptPageToken(input.accessToken, this.encryptionKey());
      return await this.withLockedPage({ metaPageId: input.metaPageId }, async (tx, page, deadline) => {
        const actor = await requirePagePermissionActor(tx, connectingUser.id);
        const merchantId = pageConnectionOwner(actor);
        if (actor.role !== connectingUser.role) {
          throw new ForbiddenException('Facebook Page connection is no longer authorized');
        }
        if (page && page.merchantId !== merchantId) throw new ConflictException('Facebook Page is already registered');
        const action = page ? FacebookPagePermissions.reconnect : FacebookPagePermissions.connect;
        if (!actor.grants.has(action)) {
          throw new ForbiddenException('Facebook Page connection is not authorized for this action');
        }

        const data = { name: input.name, pageAccessTokenEncrypted };
        const refreshing = page?.connectionStatus === 'APPROVED' && page.isActive;
        if (merchantId !== null && !refreshing) {
          const pending = { ...data, ...clearReview, connectionStatus: 'PENDING', isActive: false } as const;
          if (page) await tx.facebookPage.update({ where: { id: page.id }, data: pending });
          else await tx.facebookPage.create({ data: { ...pending, merchantId, metaPageId: input.metaPageId } });
          return true;
        }

        // Only the current owner can renew an active approval. Keep the existing review history.
        const target = page ?? await tx.facebookPage.create({
          data: { ...data, merchantId: null, metaPageId: input.metaPageId, connectionStatus: 'APPROVED', isActive: false },
        });
        subscribing = true;
        const ownership = merchantId === null ? 'company' : 'merchant';
        const subscribed = await this.subscribe(input.metaPageId, input.accessToken, ownership, deadline, refreshing);
        subscribing = false;
        if (!subscribed) return false;
        await tx.facebookPage.update({
          where: { id: target.id }, data: { ...data, connectionStatus: 'APPROVED', isActive: true },
        });
        return true;
      });
    } catch (error) {
      if (!subscribing) {
        logConnectFailure(this.logger, 'page_credential_persistence',
          error instanceof ConflictException ? 'credential_conflict' : 'credential_save_failed', null, undefined, input.metaPageId);
      }
      throw error;
    }
  }

  review(pageId: string, userId: string, decision: 'APPROVED' | 'REJECTED', reviewNote?: string) {
    return this.withLockedPage({ id: pageId }, async (tx, page, deadline) => {
      const actor = await requirePagePermissionActor(tx, userId);
      if (actor.role !== UserRoles.CEO) throw new ForbiddenException('Only the CEO can review Page requests');
      const action = decision === 'APPROVED' ? FacebookPagePermissions.approve : FacebookPagePermissions.reject;
      if (!actor.grants.has(FacebookPagePermissions.review) || !actor.grants.has(action)) {
        throw new ForbiddenException('Facebook Page review action is not authorized');
      }
      if (!page || !page.merchantId) throw new NotFoundException('Facebook Page request not found');
      if (decision === 'APPROVED') {
        if (page.connectionStatus !== 'PENDING' || page.isActive || !page.pageAccessTokenEncrypted) {
          throw new ConflictException('Only pending Facebook Page requests with a credential can be approved');
        }
        const token = this.storedToken(page.pageAccessTokenEncrypted);
        if (!await this.subscribe(page.metaPageId, token, 'merchant', deadline)) {
          throw new BadGatewayException('Facebook could not subscribe this Page');
        }
      } else {
        if (page.connectionStatus === 'REJECTED') throw new ConflictException('Facebook Page request is already rejected');
        await this.removeSubscription(page, deadline);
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
    change: (tx: Prisma.TransactionClient, page: FacebookPage | null, deadline: AbortSignal) => Promise<T>,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Leave time for local persistence and commit after remote work.
        const deadline = AbortSignal.timeout(transactionTimeout - 2_000);
        // Serialize credential changes and Graph calls for the same Page across API instances.
        const rows = 'id' in where
          ? await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM facebook_pages WHERE id = ${where.id} FOR UPDATE`
          : await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM facebook_pages WHERE metaPageId = ${where.metaPageId} FOR UPDATE`;
        return change(tx, rows.length ? await tx.facebookPage.findUnique({ where: { id: rows[0].id } }) : null, deadline);
      }, { isolationLevel: 'ReadCommitted', timeout: transactionTimeout });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2024', 'P2028'].includes(error.code)) {
        this.logger.warn({ event: 'facebook_page_transaction_failed', code: error.code });
        throw new ServiceUnavailableException('Facebook Page transaction unavailable. Retry the operation.');
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) {
        throw new ConflictException('Facebook Page changed during this request. Retry the operation.');
      }
      throw error;
    }
  }

  private async removeSubscription(
    page: { metaPageId: string; pageAccessTokenEncrypted: string | null; isActive: boolean },
    deadline: AbortSignal,
    companyPage = false,
  ) {
    if (!page.pageAccessTokenEncrypted && !page.isActive) return;
    const token = this.storedToken(page.pageAccessTokenEncrypted);
    const context: SubscriptionContext = {
      metaPageId: page.metaPageId, ownership: companyPage ? 'company' : 'merchant',
      operation: 'check_subscription', tokenType: 'Page',
    };
    if (!await this.readSubscription(context, token, deadline)) return;
    if (companyPage) {
      await this.unsubscribe(context, token, token, deadline);
    } else {
      const appToken = `${this.config.getOrThrow<string>('META_APP_ID')}|${this.config.getOrThrow<string>('META_APP_SECRET')}`;
      await this.unsubscribe(context, appToken, token, deadline);
    }
  }

  private storedToken(encrypted: string | null) {
    const key = this.encryptionKey();
    if (encrypted) {
      try {
        const token = decryptPageToken(encrypted, key);
        if (token) return token;
      } catch {
        // Never include the ciphertext or decryption error in the response.
      }
    }
    throw new ServiceUnavailableException('Facebook Page credential unavailable. Reconnect this Page.');
  }

  private async subscribe(
    metaPageId: string, accessToken: string, ownership: SubscriptionContext['ownership'], deadline: AbortSignal, refreshing = false,
  ) {
    const context: SubscriptionContext = { metaPageId, ownership, operation: 'check_subscription', tokenType: 'Page' };
    let fields = subscribedFields;
    if (refreshing) {
      const existing = await this.readSubscription(context, accessToken, deadline, true);
      if (hasRequiredFields(existing)) return true;
      fields = [...new Set([...subscribedFields, ...(existing?.subscribed_fields ?? [])])];
    }
    return this.mutateSubscription(context, accessToken, deadline, true, async (signal) => {
      let response: Response;
      try {
        response = await this.subscriptionRequest(this.subscriptionUrl(metaPageId), accessToken, signal, {
          method: 'POST',
          body: JSON.stringify({ subscribed_fields: fields.join(',') }),
        });
      } catch {
        logConnectFailure(this.logger, 'page_subscription', 'subscription_request_failed', null, undefined, metaPageId);
        return 'transient';
      }
      const body = await response.json().catch(() => null) as MutationBody | null;
      const result = mutationResult(response, body);
      if (result !== 'acknowledged') {
        logConnectFailure(this.logger, 'page_subscription', 'subscription_not_confirmed', response.status, body?.error, metaPageId);
      }
      checkAuthorization(body?.error, 'Page');
      return result;
    });
  }

  private async readSubscription(
    context: SubscriptionContext, pageToken: string, deadline: AbortSignal, requireFields = false,
  ): Promise<AppSubscription | null> {
    const appId = this.config.getOrThrow<string>('META_APP_ID');
    const url = this.subscriptionUrl(context.metaPageId);
    url.searchParams.set('fields', requireFields ? 'id,subscribed_fields' : 'id');
    const maxPages = 10;
    let retries = 0;
    let signal = this.requestSignal(deadline);
    for (let index = 0; index < maxPages;) {
      let response: Response;
      try {
        response = await this.subscriptionRequest(url, pageToken, signal, undefined, context);
      } catch (error) {
        if (deadline.aborted || retries >= retryDelays.length) throw error;
        await this.waitForRetry(retries++, deadline);
        signal = this.requestSignal(deadline);
        continue;
      }
      const body = await response.json().catch(() => ({})) as {
        error?: MetaError;
        data?: AppSubscription[]; paging?: { next?: string; cursors?: { after?: string } };
      };
      if (!response.ok || body?.error || !Array.isArray(body?.data)
        || !body.data.every(app => typeof app?.id === 'string' && app.id.length > 0 && app.id.trim() === app.id)) {
        this.logFailure(context, response.status, body?.error, 'Subscription check failed');
        checkAuthorization(body?.error, 'Page');
        if (retries < retryDelays.length && (signal.aborted || (response.status === 500 && body?.error?.code === 2))) {
          await this.waitForRetry(retries++, deadline);
          signal = this.requestSignal(deadline);
          continue;
        }
        break;
      }
      const app = body.data.find(({ id }) => id === appId);
      if (app) {
        if (!requireFields || (Array.isArray(app.subscribed_fields)
          && app.subscribed_fields.every(field => typeof field === 'string' && /^[a-z0-9_]+$/.test(field)))) return app;
        this.logFailure(context, response.status, undefined, 'Subscribed fields could not be verified');
        break;
      }
      if (body.paging === undefined || (body.paging && typeof body.paging === 'object'
        && !Array.isArray(body.paging) && body.paging.next === undefined)) return null;
      index++;
      if (typeof body.paging?.next !== 'string' || !body.paging.next
        || typeof body.paging.cursors?.after !== 'string' || !body.paging.cursors.after || index === maxPages) {
        this.logFailure(context, response.status, undefined, 'Incomplete subscription pagination');
        break;
      }
      url.searchParams.set('after', body.paging.cursors.after);
    }
    throw new BadGatewayException('Facebook could not check this Page subscription');
  }

  private async unsubscribe(context: SubscriptionContext, accessToken: string, pageToken: string, deadline: AbortSignal) {
    const companyPage = context.ownership === 'company';
    const mutationContext: SubscriptionContext = {
      ...context, operation: 'unsubscribe', tokenType: companyPage ? 'Page' : 'App',
    };
    const removed = await this.mutateSubscription(context, pageToken, deadline, false, async (signal) => {
      let response: Response;
      try {
        response = await this.subscriptionRequest(this.subscriptionUrl(context.metaPageId), accessToken, signal, { method: 'DELETE' }, mutationContext);
      } catch {
        return 'transient';
      }
      const body = await response.json().catch(() => null) as MutationBody | null;
      const result = mutationResult(response, body);
      if (result !== 'acknowledged') {
        this.logFailure(mutationContext, response.status, body?.error, 'Unsubscribe failed or unconfirmed');
      }
      checkAuthorization(body?.error, mutationContext.tokenType);
      return result;
    });
    if (!removed) throw new BadGatewayException('Facebook could not unsubscribe this Page');
  }

  private async mutateSubscription(
    context: SubscriptionContext,
    pageToken: string,
    deadline: AbortSignal,
    connecting: boolean,
    mutate: (signal: AbortSignal) => Promise<MutationResult>,
  ) {
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      const result = await mutate(this.requestSignal(deadline));
      if (result === 'failure') return false;
      if (result === 'transient' && attempt < retryDelays.length) {
        await this.waitForRetry(attempt, deadline);
      }

      // A successful response or a lost response can both precede a delayed state change.
      const app = await this.readSubscription(context, pageToken, deadline, connecting);
      if (connecting ? hasRequiredFields(app) : app === null) return true;
      if (result === 'acknowledged') {
        // Allow propagation without repeating an acknowledged mutation.
        for (let poll = attempt; poll < retryDelays.length; poll++) {
          await this.waitForRetry(poll, deadline);
          const current = await this.readSubscription(context, pageToken, deadline, connecting);
          if (connecting ? hasRequiredFields(current) : current === null) return true;
        }
        break;
      }
    }
    this.logFailure(context, null, undefined, connecting ? 'Required webhook fields not confirmed' : 'App still subscribed');
    return false;
  }

  private requestSignal(deadline: AbortSignal) {
    if (deadline.aborted) throw new BadGatewayException('Facebook subscription deadline exceeded');
    return AbortSignal.any([deadline, AbortSignal.timeout(graphRequestTimeout)]);
  }

  private async waitForRetry(index: number, deadline: AbortSignal) {
    try {
      await delay(retryDelays[index], undefined, { signal: deadline });
    } catch {
      throw new BadGatewayException('Facebook subscription retry deadline exceeded');
    }
  }

  private subscriptionUrl(metaPageId: string) {
    const version = this.config.get<string>('FACEBOOK_GRAPH_VERSION') ?? 'v26.0';
    return new URL(`https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(metaPageId)}/subscribed_apps`);
  }

  private logFailure(context: SubscriptionContext, status: number | null, error: MetaError | undefined, fallback: string) {
    const trace = error?.fbtrace_id;
    this.logger.warn({
      event: 'facebook_subscription_error',
      ...context,
      httpStatus: status ?? null,
      code: Number.isSafeInteger(error?.code) ? error?.code : null,
      error_subcode: Number.isSafeInteger(error?.error_subcode) ? error?.error_subcode : null,
      message: safeMessage(error, fallback),
      fbtrace_id: typeof trace === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(trace) ? trace : null,
    });
  }

  private async subscriptionRequest(url: URL, token: string, signal: AbortSignal, init?: RequestInit, context?: SubscriptionContext) {
    try {
      return await fetch(url.toString(), {
        ...init, signal, redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
      });
    } catch {
      if (context) this.logFailure(context, null, undefined, signal.aborted ? 'Subscription request timed out' : 'Subscription request failed');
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
