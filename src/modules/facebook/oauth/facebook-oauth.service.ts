import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaService } from '../../../database/prisma.service.js';
import { logConnectFailure } from '../facebook-connect-diagnostics.js';
import { FacebookPagePermissions } from '../../../common/constants/permission.constants.js';
import { requirePagePermissionActor, type PageActor } from '../pages/facebook-page-access.js';
import { FacebookPageCredentialService } from '../pages/facebook-page-credential.service.js';

type GraphPage = { id?: string; name?: string; access_token?: string };
type GraphResponse = { error?: { code?: number; error_subcode?: number; fbtrace_id?: string } };
type GraphPageList = GraphResponse & { data?: GraphPage[]; paging?: { next?: string } };

export const OAUTH_STATE_TTL = 10 * 60 * 1000;

@Injectable()
export class FacebookOAuthService {
  private readonly logger = new Logger(FacebookOAuthService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly credentials: FacebookPageCredentialService,
    private readonly prisma: PrismaService,
  ) {}

  async authorizationUrl(userId: string) {
    const actor = await requirePagePermissionActor(this.prisma, userId);
    this.requireOAuthPermission(actor);
    const url = new URL(`https://www.facebook.com/${this.version()}/dialog/oauth`);
    url.searchParams.set('client_id', this.appId());
    url.searchParams.set('redirect_uri', this.redirectUri());
    url.searchParams.set('config_id', this.oauthConfigId());
    url.searchParams.set('state', this.signState(actor));
    if (this.systemUserConfiguration()) {
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('override_default_response_type', 'true');
    }
    return url.toString();
  }

  async complete(code: string | undefined, state: string | undefined, userId: string) {
    let connectingUser: PageActor;
    try {
      connectingUser = this.readState(state);
      if (userId !== connectingUser.id) throw new ForbiddenException('Facebook OAuth state belongs to a different user');
    } catch (error) {
      logConnectFailure(this.logger, 'state_validation', 'signed_state_rejected');
      throw error;
    }
    const actor = await requirePagePermissionActor(this.prisma, connectingUser.id);
    if (actor.role !== connectingUser.role) {
      throw new ForbiddenException('Facebook Page connection is no longer authorized');
    }
    this.requireOAuthPermission(actor);
    if (!code) {
      logConnectFailure(this.logger, 'oauth_callback', 'missing_authorization_code');
      throw new BadRequestException('Facebook did not return an authorization code');
    }
    const shortLived = await this.exchangeCode(code);
    const userToken = await this.exchangeLongLived(shortLived);
    const pages = await this.listPages(userToken);
    let connected = 0;
    let failed = 0;
    for (const page of pages) {
      if (typeof page?.id !== 'string' || !page.id.trim() || typeof page.name !== 'string' || !page.name.trim()
        || typeof page.access_token !== 'string' || !page.access_token.trim()) {
        logConnectFailure(this.logger, 'page_discovery', 'incomplete_page_record');
        failed += 1;
        continue;
      }
      try {
        const saved = await this.credentials.saveConnectedPage({
          metaPageId: page.id,
          name: page.name,
          accessToken: page.access_token,
        }, { id: actor.id, role: actor.role });
        if (saved) connected += 1;
        else failed += 1;
      } catch (error) {
        // A failed subscription or conflicting owner must not block other authorized Pages.
        if (!(error instanceof ConflictException || error instanceof BadGatewayException || error instanceof ForbiddenException)) throw error;
        failed += 1;
      }
    }
    return { connected, failed, userId: actor.id };
  }

  private requireOAuthPermission(actor: PageActor & { grants: Set<string> }) {
    if (!actor.grants.has(FacebookPagePermissions.connect) && !actor.grants.has(FacebookPagePermissions.reconnect)) {
      throw new ForbiddenException('Facebook Page connection is not authorized');
    }
  }

  private async exchangeCode(code: string) {
    const url = new URL(`https://graph.facebook.com/${this.version()}/oauth/access_token`);
    url.searchParams.set('client_id', this.appId());
    url.searchParams.set('client_secret', this.appSecret());
    url.searchParams.set('redirect_uri', this.redirectUri());
    url.searchParams.set('code', code);
    const { body, status } = await this.graphGet<GraphResponse & { access_token?: string }>(url, 'access_token_exchange');
    if (typeof body?.access_token !== 'string' || !body.access_token.trim()) {
      logConnectFailure(this.logger, 'access_token_exchange', 'missing_access_token', status, body?.error);
      throw new ServiceUnavailableException('Facebook did not return a user token');
    }
    return body.access_token;
  }

  private async exchangeLongLived(shortLived: string) {
    const url = new URL(`https://graph.facebook.com/${this.version()}/oauth/access_token`);
    url.searchParams.set('grant_type', 'fb_exchange_token');
    url.searchParams.set('client_id', this.appId());
    url.searchParams.set('client_secret', this.appSecret());
    url.searchParams.set('fb_exchange_token', shortLived);
    const { body, status } = await this.graphGet<GraphResponse & { access_token?: string }>(url, 'long_lived_token_exchange');
    if (typeof body?.access_token !== 'string' || !body.access_token.trim()) {
      logConnectFailure(this.logger, 'long_lived_token_exchange', 'missing_long_lived_token', status, body?.error);
      throw new ServiceUnavailableException('Facebook did not return a long-lived token');
    }
    return body.access_token;
  }

  private async listPages(userToken: string) {
    const pages: GraphPage[] = [];
    let next = `https://graph.facebook.com/${this.version()}/me/accounts?fields=id,name,access_token&limit=50`;
    const headers = { Authorization: `Bearer ${userToken}` };
    for (let page = 0; page < 10 && next; page += 1) {
      let url: URL;
      try {
        url = new URL(next);
        if (url.origin !== 'https://graph.facebook.com') throw new ServiceUnavailableException('Facebook Page list failed');
      } catch {
        logConnectFailure(this.logger, 'page_discovery', 'invalid_graph_url');
        throw new ServiceUnavailableException('Facebook Page list failed');
      }
      const { body, status } = await this.graphGet<GraphPageList>(url, 'page_discovery', headers);
      if (body?.error || !Array.isArray(body?.data)) {
        logConnectFailure(this.logger, 'page_discovery', 'missing_or_invalid_page_list', status, body?.error);
        throw new ServiceUnavailableException('Facebook Page list failed');
      } else if (page === 0 && body.data.length === 0 && !body.paging?.next) {
        logConnectFailure(this.logger, 'page_discovery', 'no_pages_returned', status);
      }
      pages.push(...(body.data ?? []));
      next = body.paging?.next ?? '';
    }
    return pages;
  }

  private async graphGet<T extends GraphResponse>(
    url: URL,
    stage: 'access_token_exchange' | 'long_lived_token_exchange' | 'page_discovery',
    headers?: HeadersInit,
  ): Promise<{ body: T; status: number }> {
    const message = stage === 'page_discovery' ? 'Facebook Page list failed' : 'Facebook token exchange failed';
    // An authorization code is single use. Only discovery is safe to replay after a lost response.
    const retries = stage === 'page_discovery' ? 2 : 0;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) await delay(250 * attempt);
      let status: number | null = null;
      const signal = AbortSignal.timeout(5_000);
      try {
        const response = await fetch(url, { headers, redirect: 'error', signal });
        status = response.status;
        const body = await response.json() as T;
        if (response.ok && !body?.error) return { body, status };
        logConnectFailure(this.logger, stage, 'graph_request_rejected', status, body?.error);
        if (status !== 500 || body?.error?.code !== 2) break;
      } catch {
        const reason = signal.aborted ? 'graph_timeout' : status === null ? 'graph_transport_failure' : 'invalid_graph_response';
        logConnectFailure(this.logger, stage, reason, status);
        if (status !== null && !signal.aborted) break;
      }
    }
    throw new ServiceUnavailableException(message);
  }

  private signState(actor: PageActor) {
    const payload = Buffer.from(JSON.stringify({
      userId: actor.id,
      role: actor.role,
      nonce: randomUUID(),
      exp: Date.now() + OAUTH_STATE_TTL,
    })).toString('base64url');
    const signature = createHmac('sha256', this.appSecret()).update(payload).digest('base64url');
    return `${payload}.${signature}`;
  }

  private readState(state: string | undefined) {
    if (typeof state !== 'string' || !/^[\w-]+\.[\w-]+$/.test(state)) {
      throw new BadRequestException('Invalid Facebook OAuth state');
    }
    const [payload, signature] = state.split('.');
    const expected = createHmac('sha256', this.appSecret()).update(payload).digest('base64url');
    const left = Buffer.from(signature);
    const right = Buffer.from(expected);
    if (left.length !== right.length || !timingSafeEqual(left, right)) {
      throw new BadRequestException('Invalid Facebook OAuth state');
    }
    let parsed: { userId?: string; role?: string; exp?: number } | null;
    try {
      parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      throw new BadRequestException('Invalid Facebook OAuth state');
    }
    if (typeof parsed?.exp !== 'number' || !Number.isFinite(parsed.exp) || parsed.exp <= Date.now()) {
      throw new BadRequestException('Facebook OAuth state expired');
    }
    if (typeof parsed.userId !== 'string' || !parsed.userId || typeof parsed.role !== 'string' || !parsed.role) {
      throw new BadRequestException('Invalid Facebook OAuth state');
    }
    return { id: parsed.userId, role: parsed.role };
  }

  private systemUserConfiguration() {
    return this.config.get<string>('FACEBOOK_OAUTH_TOKEN_KIND')?.trim().toLowerCase() === 'system';
  }

  private oauthConfigId() {
    const configId = this.config.get<string>('FACEBOOK_OAUTH_CONFIG_ID')?.trim();
    if (!configId) {
      throw new ServiceUnavailableException('FACEBOOK_OAUTH_CONFIG_ID is not configured');
    }
    return configId;
  }

  private version() {
    return this.config.get<string>('FACEBOOK_GRAPH_VERSION') ?? 'v26.0';
  }

  private appId() {
    return this.config.getOrThrow<string>('META_APP_ID');
  }

  private appSecret() {
    return this.config.getOrThrow<string>('META_APP_SECRET');
  }

  private redirectUri() {
    return this.config.get<string>('FACEBOOK_OAUTH_REDIRECT_URI')
      ?? `http://localhost:${this.config.get<string>('PORT') ?? '4000'}/facebook/pages/connect/callback`;
  }
}
