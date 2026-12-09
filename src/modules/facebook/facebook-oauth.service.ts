import { BadRequestException, ConflictException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';
import { isPageConnectRole, requirePageActor, type PageActor } from './facebook-page-access.js';
import { FacebookPageCredentialService } from './facebook-page-credential.service.js';

type GraphPage = { id?: string; name?: string; access_token?: string };
type GraphPageList = { data?: GraphPage[]; paging?: { next?: string }; error?: { message?: string; code?: number } };

export const OAUTH_STATE_TTL = 10 * 60 * 1000;

@Injectable()
export class FacebookOAuthService {
  constructor(
    private readonly config: ConfigService,
    private readonly credentials: FacebookPageCredentialService,
    private readonly prisma: PrismaService,
  ) {}

  async authorizationUrl(userId: string) {
    const actor = await requirePageActor(this.prisma, userId);
    if (!isPageConnectRole(actor.role)) throw new ForbiddenException('Facebook Page connection is not authorized');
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
    const connectingUser = this.readState(state);
    if (userId !== connectingUser.id) throw new ForbiddenException('Facebook OAuth state belongs to a different user');
    const actor = await requirePageActor(this.prisma, connectingUser.id);
    if (actor.role !== connectingUser.role || !isPageConnectRole(actor.role)) {
      throw new ForbiddenException('Facebook Page connection is no longer authorized');
    }
    if (!code) throw new BadRequestException('Facebook did not return an authorization code');
    const shortLived = await this.exchangeCode(code);
    const userToken = await this.exchangeLongLived(shortLived);
    const pages = await this.listPages(userToken);
    let connected = 0;
    let failed = 0;
    for (const page of pages) {
      if (!page.id || !page.name || !page.access_token) {
        failed += 1;
        continue;
      }
      try {
        const saved = await this.credentials.saveConnectedPage({
          metaPageId: page.id,
          name: page.name,
          accessToken: page.access_token,
        }, actor);
        if (saved) connected += 1;
        else failed += 1;
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
        failed += 1;
      }
    }
    return { connected, failed, userId: actor.id };
  }

  private async exchangeCode(code: string) {
    const url = new URL(`https://graph.facebook.com/${this.version()}/oauth/access_token`);
    url.searchParams.set('client_id', this.appId());
    url.searchParams.set('client_secret', this.appSecret());
    url.searchParams.set('redirect_uri', this.redirectUri());
    url.searchParams.set('code', code);
    const body = await this.graphGet<{ access_token?: string }>(url);
    if (!body?.access_token) throw new ServiceUnavailableException('Facebook did not return a user token');
    return body.access_token;
  }

  private async exchangeLongLived(shortLived: string) {
    const url = new URL(`https://graph.facebook.com/${this.version()}/oauth/access_token`);
    url.searchParams.set('grant_type', 'fb_exchange_token');
    url.searchParams.set('client_id', this.appId());
    url.searchParams.set('client_secret', this.appSecret());
    url.searchParams.set('fb_exchange_token', shortLived);
    const body = await this.graphGet<{ access_token?: string }>(url);
    return body?.access_token ?? shortLived;
  }

  private async listPages(userToken: string) {
    const pages: GraphPage[] = [];
    let next = `https://graph.facebook.com/${this.version()}/me/accounts?fields=id,name,access_token&limit=50`;
    const headers = { Authorization: `Bearer ${userToken}` };
    for (let page = 0; page < 10 && next; page += 1) {
      const url = new URL(next);
      if (url.origin !== 'https://graph.facebook.com') throw new ServiceUnavailableException('Facebook Page list failed');
      const body = await this.graphGet<GraphPageList>(url, 'Facebook Page list failed', headers);
      pages.push(...(body.data ?? []));
      next = body.paging?.next ?? '';
    }
    return pages;
  }

  private async graphGet<T>(url: URL, message = 'Facebook token exchange failed', headers?: HeadersInit): Promise<T> {
    try {
      const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(5_000) });
      if (!response.ok) throw new Error();
      return await response.json() as T;
    } catch {
      throw new ServiceUnavailableException(message);
    }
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
    if (typeof parsed.userId !== 'string' || !parsed.userId || !parsed.role || !isPageConnectRole(parsed.role)) {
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
