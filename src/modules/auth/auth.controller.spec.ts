import { vi } from 'vitest';
import { AuthController } from './auth.controller.js';

describe('AuthController cookies', () => {
  const user = { id: 'user-1', email: 'agent@example.com' };
  const tokens = { accessToken: 'access.jwt', refreshToken: 'refresh.jwt', user };

  function makeController() {
    const authService = {
      login: vi.fn().mockResolvedValue(tokens),
      refresh: vi.fn().mockResolvedValue({ accessToken: 'new.access', refreshToken: 'new.refresh' }),
      logout: vi.fn().mockResolvedValue(undefined),
      register: vi.fn(),
      getMe: vi.fn(),
    };
    return {
      controller: new AuthController(authService as never),
      authService,
      res: { cookie: vi.fn(), clearCookie: vi.fn() },
    };
  }

  it('sets HttpOnly session cookies on login without maxAge or expires', async () => {
    const { controller, res } = makeController();

    await controller.login({ email: 'agent@example.com', password: 'secret' }, res as never);

    expect(res.cookie).toHaveBeenCalledTimes(2);
    expect(res.cookie).toHaveBeenNthCalledWith(1, 'access_token', 'access.jwt', {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
    });
    expect(res.cookie).toHaveBeenNthCalledWith(2, 'refresh_token', 'refresh.jwt', {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
    });
    for (const [, , options] of res.cookie.mock.calls) {
      expect(options).not.toHaveProperty('maxAge');
      expect(options).not.toHaveProperty('expires');
    }
  });

  it('reuses the same session-cookie options on refresh', async () => {
    const { controller, res } = makeController();

    await controller.refresh({ cookies: { refresh_token: 'refresh.jwt' } } as never, res as never);

    expect(res.cookie).toHaveBeenNthCalledWith(1, 'access_token', 'new.access', {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
    });
    expect(res.cookie).toHaveBeenNthCalledWith(2, 'refresh_token', 'new.refresh', {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
    });
    for (const [, , options] of res.cookie.mock.calls) {
      expect(options).not.toHaveProperty('maxAge');
      expect(options).not.toHaveProperty('expires');
    }
  });
});
