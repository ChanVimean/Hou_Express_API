import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { FacebookPageCredentialService } from './facebook-page-credential.service.js';

type GraphPage = { id?: string; name?: string; access_token?: string };
type GraphPageList = { data?: GraphPage[]; paging?: { next?: string }; error?: { message?: string; code?: number } };

@Injectable()
export class FacebookOAuthService {
  constructor(
    private readonly config: ConfigService,
    private readonly credentials: FacebookPageCredentialService,
  ) {}

  authorizationUrl(userId: string) {
    const url = new URL(`https://www.facebook.com/${this.version()}/dialog/oauth`);
    url.searchParams.set('client_id', this.appId());
    url.searchParams.set('redirect_uri', this.redirectUri());
    url.searchParams.set('config_id', this.oauthConfigId());
    url.searchParams.set('state', this.signState(userId));
    if (this.systemUserConfiguration()) {
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('override_default_response_type', 'true');
    }
    return url.toString();
  }

  async complete(code: string | undefined, state: string | undefined) {
    this.readState(state);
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
      await this.credentials.saveConnectedPage({
        metaPageId: page.id,
        name: page.name,
        accessToken: page.access_token,
      });
      const subscribed = await this.subscribePage(page.id, page.access_token);
      if (subscribed) connected += 1;
      else failed += 1;
    }
    return { connected, failed };
  }

  private async exchangeCode(code: string) {
    const url = new URL(`https://graph.facebook.com/${this.version()}/oauth/access_token`);
    url.searchParams.set('client_id', this.appId());
    url.searchParams.set('client_secret', this.appSecret());
    url.searchParams.set('redirect_uri', this.redirectUri());
    url.searchParams.set('code', code);
    const body = await this.graphGet<{ access_token?: string }>(url);
    if (!body.access_token) throw new ServiceUnavailableException('Facebook did not return a user token');
    return body.access_token;
  }

  private async exchangeLongLived(shortLived: string) {
    const url = new URL(`https://graph.facebook.com/${this.version()}/oauth/access_token`);
    url.searchParams.set('grant_type', 'fb_exchange_token');
    url.searchParams.set('client_id', this.appId());
    url.searchParams.set('client_secret', this.appSecret());
    url.searchParams.set('fb_exchange_token', shortLived);
    const body = await this.graphGet<{ access_token?: string }>(url);
    return body.access_token ?? shortLived;
  }

  private async listPages(userToken: string) {
    const pages: GraphPage[] = [];
    let next = `https://graph.facebook.com/${this.version()}/me/accounts?fields=id,name,access_token&limit=50`;
    const headers = { Authorization: `Bearer ${userToken}` };
    for (let page = 0; page < 10 && next; page += 1) {
      const response = await fetch(next, { headers });
      const body = await response.json() as GraphPageList;
      if (!response.ok) throw new ServiceUnavailableException('Facebook Page list failed');
      pages.push(...(body.data ?? []));
      next = body.paging?.next ?? '';
    }
    return pages;
  }

  private async subscribePage(pageId: string, pageToken: string) {
    const url = `https://graph.facebook.com/${this.version()}/${encodeURIComponent(pageId)}/subscribed_apps`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pageToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ subscribed_fields: 'messages,messaging_postbacks' }),
    });
    return response.ok;
  }

  private async graphGet<T extends { access_token?: string }>(url: URL): Promise<T> {
    const response = await fetch(url);
    const body = await response.json() as T;
    if (!response.ok) throw new ServiceUnavailableException('Facebook token exchange failed');
    return body;
  }

  private signState(userId: string) {
    const payload = Buffer.from(JSON.stringify({
      userId,
      exp: Date.now() + 10 * 60 * 1000,
    })).toString('base64url');
    const signature = createHmac('sha256', this.appSecret()).update(payload).digest('base64url');
    return `${payload}.${signature}`;
  }

  private readState(state: string | undefined) {
    if (!state || !state.includes('.')) throw new BadRequestException('Invalid Facebook OAuth state');
    const [payload, signature] = state.split('.');
    const expected = createHmac('sha256', this.appSecret()).update(payload).digest('base64url');
    const left = Buffer.from(signature);
    const right = Buffer.from(expected);
    if (left.length !== right.length || !timingSafeEqual(left, right)) {
      throw new BadRequestException('Invalid Facebook OAuth state');
    }
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp?: number };
    if (!parsed.exp || parsed.exp < Date.now()) throw new BadRequestException('Facebook OAuth state expired');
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
