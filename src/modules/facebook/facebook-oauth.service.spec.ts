import { FacebookOAuthService } from './facebook-oauth.service.js';

describe('FacebookOAuthService authorization URL', () => {
  it('includes the Facebook Login for Business configuration ID and authorization-code parameters', () => {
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
    const service = new FacebookOAuthService(config as never, {} as never);
    const url = new URL(service.authorizationUrl('user-1'));

    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v26.0/dialog/oauth');
    expect(url.searchParams.get('client_id')).toBe('app-id');
    expect(url.searchParams.get('config_id')).toBe('config-123');
    expect(url.searchParams.get('scope')).toBeNull();
    expect(url.searchParams.get('response_type')).toBeNull();
    expect(url.searchParams.get('override_default_response_type')).toBeNull();
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:4000/facebook/pages/connect/callback');
    expect(url.searchParams.get('state')).toMatch(/^[^.]+\.[^.]+$/);
  });
});
