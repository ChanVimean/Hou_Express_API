import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { Test } from '@nestjs/testing';
import bcrypt from 'bcrypt';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import { vi } from 'vitest';
import { PrismaService } from '../../database/prisma.service.js';
import { AuthController } from '../auth/auth.controller.js';
import { AuthService } from '../auth/auth.service.js';
import { ChatGateway } from './chat.gateway.js';

const origin = 'http://localhost:3000';
const userId = 'fixture-agent';
const event = { pageId: 'page-a', conversationId: 'conversation-a', messageId: 'message-a' };

describe('Inbox gateway security', () => {
  let app: INestApplication;
  let gateway: ChatGateway;
  let jwt: JwtService;
  let url: string;
  let inboxPermission: boolean;
  let activeUser: boolean;
  const companyPage = { merchantId: null, connectionStatus: 'APPROVED', isActive: true };
  const pages = new Map<string, { merchantId: string | null; connectionStatus: string; isActive: boolean }>();
  const roles = new Map<string, string>();
  const clients = new Set<Socket>();
  const sessions = new Map<string, {
    id: string; userId: string; expiresAt: Date; tokenHash?: string; revokedAt?: Date;
  }>();
  const pageLookup = vi.fn(({ where }: { where: { id: string } }) => pages.get(where.id) ?? null);

  beforeEach(async () => {
    vi.stubEnv('INBOX_SOCKET_ORIGINS', origin);
    vi.stubEnv('JWT_REFRESH_SECRET', 'fixture-refresh-signing-key');
    vi.stubEnv('JWT_ACCESS_EXPIRES_IN', '60m');
    jwt = new JwtService({ secret: 'fixture-access-signing-key', signOptions: { expiresIn: '15m' } });
    pages.clear();
    pages.set('page-a', companyPage);
    pages.set('page-b', companyPage);
    roles.clear();
    sessions.clear();
    inboxPermission = true;
    activeUser = true;
    pageLookup.mockClear();
    const user = {
      id: userId,
      status: 1,
      email: 'agent@example.invalid',
      username: 'agent',
      name: 'Agent',
      hashPassword: await bcrypt.hash('fixture-password', 4),
      role: { name: 'STAFF', permissions: [{ permission: { slug: 'inbox.view' } }] },
    };
    const prisma = {
      user: { findUnique: () => user },
      refreshSession: {
        create: ({ data }: { data: { id: string; userId: string; expiresAt: Date; tokenHash: string } }) =>
          sessions.set(data.id, data),
        findMany: ({ where, select }: { where: { id: { in: string[] }; user: unknown }; select: unknown }) => {
          expect(where.user).toEqual({ status: 1 });
          expect(select).toMatchObject({
            user: { select: { role: { select: {
              permissions: { where: { permission: { slug: 'inbox.view' } } },
            } } } },
          });
          return [...sessions.values()].filter((session) =>
            where.id.in.includes(session.id) && !session.revokedAt &&
            session.expiresAt.getTime() > Date.now() && activeUser,
          ).map((session) => ({ ...session, user: { role: {
            name: roles.get(session.userId) ?? 'STAFF',
            permissions: inboxPermission ? [{ permissionId: 'view' }] : [],
          } } }));
        },
        findUnique: ({ where }: { where: { tokenHash: string } }) => {
          const session = [...sessions.values()].find((item) => item.tokenHash === where.tokenHash);
          return session && { ...session, user };
        },
        updateMany: ({ where, data }: { where: { id: string; userId?: string }; data: { revokedAt: Date } }) => {
          const session = sessions.get(where.id);
          if (!session || session.revokedAt || (where.userId && where.userId !== session.userId)) return { count: 0 };
          session.revokedAt = data.revokedAt;
          return { count: 1 };
        },
      },
      facebookPage: { findUnique: pageLookup },
    };
    const module = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        ChatGateway,
        AuthService,
        { provide: JwtService, useValue: jwt },
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.useWebSocketAdapter(new IoAdapter(app));
    app.use(cookieParser());
    await app.listen(0, '127.0.0.1');
    gateway = app.get(ChatGateway);
    url = await app.getUrl();
  });

  afterEach(async () => {
    for (const client of clients) client.disconnect();
    clients.clear();
    await app?.close();
    vi.unstubAllEnvs();
  });

  function token(options: { jwtExpiry?: number; sessionExpiry?: number; actorId?: string } = {}) {
    const sid = randomUUID();
    const actorId = options.actorId ?? userId;
    sessions.set(sid, { id: sid, userId: actorId, expiresAt: new Date(Date.now() + (options.sessionExpiry ?? 60_000)) });
    return jwt.sign({ sub: actorId, sid }, { expiresIn: options.jwtExpiry ?? 60 });
  }

  function client(accessToken?: string, transport = 'websocket', requestOrigin: string | null = origin) {
    const socket = io(`${url}/inbox`, {
      autoConnect: false,
      reconnection: false,
      transports: [transport],
      timeout: 1_500,
      extraHeaders: {
        ...(requestOrigin ? { Origin: requestOrigin } : {}),
        ...(accessToken ? { Cookie: `access_token=${accessToken}` } : {}),
      },
    });
    clients.add(socket);
    return socket;
  }

  function connect(socket: Socket) {
    const done = new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    socket.connect();
    return done;
  }

  function room(socket: Socket, eventName: string, data: unknown) {
    return socket.timeout(1_000).emitWithAck(eventName, data);
  }

  it.each(['websocket', 'polling'])('rejects anonymous and untrusted %s connections', async (transport) => {
    await expect(connect(client(undefined, transport))).rejects.toThrow('Unauthorized');
    await expect(connect(client(token(), transport, 'https://untrusted.invalid'))).rejects.toThrow();
    await expect(connect(client(token(), transport, null))).rejects.toThrow();
    const trusted = client(token(), transport);
    await connect(trusted);
    await expect(room(trusted, 'page:join', { pageId: 'page-a' })).resolves.toMatchObject({ success: true });
  });

  it('blocks an untrusted WebSocket upgrade on a trusted polling connection', async () => {
    const socket = io(`${url}/inbox`, {
      autoConnect: false,
      reconnection: false,
      transports: ['polling', 'websocket'],
      extraHeaders: { Origin: origin, Cookie: `access_token=${token()}` },
      transportOptions: { websocket: { extraHeaders: { Origin: 'https://untrusted.invalid' } } },
    });
    clients.add(socket);
    const rejected = new Promise<void>((resolve) => {
      socket.io.once('open', () => socket.io.engine.once('upgradeError', () => resolve()));
    });
    await connect(socket);
    await rejected;
    expect(socket.io.engine.transport.name).toBe('polling');
  });

  it('rejects invalid, expired, unbound, revoked and unauthorized JWT sessions', async () => {
    const revoked = token();
    sessions.get(jwt.decode(revoked).sid)!.revokedAt = new Date();
    for (const access of [
      'invalid',
      token({ jwtExpiry: -1 }),
      token({ sessionExpiry: -1 }),
      jwt.sign({ sub: userId }),
      revoked,
    ]) {
      await expect(connect(client(access))).rejects.toThrow('Unauthorized');
    }
    inboxPermission = false;
    await expect(connect(client(token()))).rejects.toThrow('Unauthorized');
    inboxPermission = true;
    activeUser = false;
    await expect(connect(client(token()))).rejects.toThrow('Unauthorized');
  });

  it('guards room changes and delivers only allowlisted fields to sockets in the selected Page room', async () => {
    const selected = client(token());
    const otherPage = client(token());
    await Promise.all([connect(selected), connect(otherPage)]);
    await room(otherPage, 'page:join', { pageId: 'page-b' });
    await room(selected, 'page:join', { pageId: 'page-a' });
    pageLookup.mockClear();
    await expect(room(selected, 'page:join', { pageId: 'page-b', extra: 'unexpected' })).resolves.toMatchObject({ success: false });
    await expect(room(selected, 'page:join', { pageId: 'a'.repeat(65) })).resolves.toMatchObject({ success: false });
    expect(pageLookup).not.toHaveBeenCalled();
    await expect(room(selected, 'page:join', { pageId: 'inactive-page' })).resolves.toMatchObject({ success: false });
    await expect(room(selected, 'page:leave', { pageId: 'page-b' })).resolves.toMatchObject({ success: false });

    const outOfRoom = vi.fn();
    otherPage.on('message:new', outOfRoom);
    const received = new Promise((resolve) => selected.once('message:new', resolve));
    const privateFields = { ...event, text: 'private message', pageAccessToken: 'fixture-page-token', jwt: token() };
    await gateway.emitNewMessage(privateFields);
    await expect(received).resolves.toEqual(event);
    expect(outOfRoom).not.toHaveBeenCalled();
    await expect(room(selected, 'page:leave', { pageId: 'page-a' })).resolves.toMatchObject({ success: true });
    expect(gateway.server.adapter.rooms.has('page:page-a')).toBe(false);
  });

  it('preserves the standby channel for an authorized inbox socket', async () => {
    const selected = client(token());
    await connect(selected);
    await room(selected, 'page:join', { pageId: 'page-a' });
    const received = new Promise(resolve => selected.once('message:new', resolve));
    await gateway.emitNewMessage({ ...event, channel: 'standby' });
    await expect(received).resolves.toEqual({ ...event, channel: 'standby' });
  });

  it('disconnects on stored session expiry and removes room membership', async () => {
    const socket = client(token({ sessionExpiry: 1_000 }));
    await connect(socket);
    await room(socket, 'page:join', { pageId: 'page-a' });
    await new Promise((resolve) => socket.once('disconnect', resolve));
    expect(gateway.server.adapter.rooms.has('page:page-a')).toBe(false);
  });

  it('disconnects an existing socket when its access JWT expires', async () => {
    const socket = client(token({ jwtExpiry: 2 }));
    await connect(socket);
    await new Promise((resolve) => socket.once('disconnect', resolve));
    expect(socket.connected).toBe(false);
  });

  it('binds HTTP login and refresh cookies to the stored sessions and disconnects on logout', async () => {
    const login = await fetch(`${url}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'agent@example.invalid', password: 'fixture-password' }),
    });
    expect(login.ok).toBe(true);
    const access = readCookie(login, 'access_token');
    const refresh = readCookie(login, 'refresh_token');
    const oldSocket = client(access);
    await connect(oldSocket);
    const rotatedDisconnect = new Promise((resolve) => oldSocket.once('disconnect', resolve));
    const rotated = await fetch(`${url}/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: `refresh_token=${refresh}` },
    });
    expect(rotated.ok).toBe(true);
    await rotatedDisconnect;

    const newAccess = readCookie(rotated, 'access_token');
    const socket = client(newAccess);
    await connect(socket);
    await room(socket, 'page:join', { pageId: 'page-a' });
    const received = vi.fn();
    socket.on('message:new', received);
    const loggedOut = new Promise((resolve) => socket.once('disconnect', resolve));
    const logout = await fetch(`${url}/auth/logout`, {
      method: 'POST',
      headers: { Cookie: `refresh_token=${readCookie(rotated, 'refresh_token')}` },
    });
    expect(logout.ok).toBe(true);
    await loggedOut;
    await gateway.emitNewMessage(event);
    expect(received).not.toHaveBeenCalled();
    expect(gateway.server.adapter.rooms.has('page:page-a')).toBe(false);
    await expect(connect(client(newAccess))).rejects.toThrow('Unauthorized');
  });

  it('revokes a socket session when logout only has the access cookie', async () => {
    const access = token();
    const socket = client(access);
    await connect(socket);
    const disconnected = new Promise((resolve) => socket.once('disconnect', resolve));
    const response = await fetch(`${url}/auth/logout`, {
      method: 'POST',
      headers: { Cookie: `access_token=${access}` },
    });
    expect(response.ok).toBe(true);
    await disconnected;
    await expect(connect(client(access))).rejects.toThrow('Unauthorized');
  });

  it('stops event delivery when Page access is removed', async () => {
    const socket = client(token());
    await connect(socket);
    await room(socket, 'page:join', { pageId: 'page-a' });
    const received = vi.fn();
    socket.on('message:new', received);
    pages.delete('page-a');
    await gateway.emitNewMessage(event);
    expect(gateway.server.adapter.rooms.has('page:page-a')).toBe(false);
    expect(received).not.toHaveBeenCalled();
  });

  it('scopes merchant rooms and rechecks approval, role and ownership before each delivery', async () => {
    roles.set('ceo', 'CEO');
    roles.set('merchant', 'MERCHANT');
    roles.set('other-merchant', 'MERCHANT');
    const page = { merchantId: 'merchant', connectionStatus: 'APPROVED', isActive: true };
    pages.set('page-a', page);
    pages.set('other-page', { ...page, merchantId: 'other-merchant' });
    pages.set('pending', { ...page, connectionStatus: 'PENDING', isActive: false });
    pages.set('rejected', { ...page, connectionStatus: 'REJECTED', isActive: false });
    const [merchant, other, ceo, staff] = ['merchant', 'other-merchant', 'ceo', userId].map((actorId) => client(token({ actorId })));
    await Promise.all([merchant, other, ceo, staff].map(connect));

    await expect(room(staff, 'page:join', { pageId: 'page-b' })).resolves.toMatchObject({ success: true });
    await expect(room(other, 'page:join', { pageId: 'other-page' })).resolves.toMatchObject({ success: true });
    await expect(room(ceo, 'page:join', { pageId: 'other-page' })).resolves.toMatchObject({ success: true });
    await expect(room(staff, 'page:join', { pageId: 'other-page' })).resolves.toMatchObject({ success: false });
    await expect(room(staff, 'page:join', { pageId: 'pending' })).resolves.toMatchObject({ success: false });
    const companyEvent = { ...event, pageId: 'page-b' };
    const companyReceived = new Promise((resolve) => staff.once('message:new', resolve));
    await gateway.emitNewMessage(companyEvent);
    await expect(companyReceived).resolves.toEqual(companyEvent);

    for (const socket of [merchant, ceo]) {
      await expect(room(socket, 'page:join', { pageId: 'page-a' })).resolves.toMatchObject({ success: true });
    }
    for (const socket of [other, staff]) {
      await expect(room(socket, 'page:join', { pageId: 'page-a' })).resolves.toMatchObject({ success: false });
    }
    for (const pageId of ['page-b', 'other-page', 'pending', 'rejected']) {
      await expect(room(merchant, 'page:join', { pageId })).resolves.toMatchObject({ success: false });
    }

    const merchantReceived = new Promise((resolve) => merchant.once('message:new', resolve));
    const ceoReceived = new Promise((resolve) => ceo.once('message:new', resolve));
    const staffReceived = vi.fn();
    staff.on('message:new', staffReceived);
    // Simulate membership left over from an earlier authorization decision.
    await gateway.server.sockets.get(staff.id!)!.join('page:page-a');
    await gateway.emitNewMessage(event);
    await expect(merchantReceived).resolves.toEqual(event);
    await expect(ceoReceived).resolves.toEqual(event);
    expect(staffReceived).not.toHaveBeenCalled();
    expect(gateway.server.adapter.rooms.get('page:page-a')?.has(staff.id!)).toBe(false);

    const otherEvent = { ...event, pageId: 'other-page', reason: 'SALES_STATUS' } as const;
    const otherReceived = new Promise((resolve) => other.once('conversation:updated', resolve));
    staff.on('conversation:updated', staffReceived);
    await gateway.server.sockets.get(staff.id!)!.join('page:other-page');
    await gateway.emitConversationUpdated(otherEvent);
    await expect(otherReceived).resolves.toEqual(otherEvent);
    expect(staffReceived).not.toHaveBeenCalled();
    expect(gateway.server.adapter.rooms.get('page:other-page')?.has(staff.id!)).toBe(false);

    roles.set('merchant', 'STAFF');
    await gateway.emitNewMessage(event);
    expect(gateway.server.adapter.rooms.get('page:page-a')?.has(merchant.id!)).toBe(false);
    pages.set('page-a', { ...page, isActive: false });
    await gateway.emitNewMessage(event);
    expect(gateway.server.adapter.rooms.has('page:page-a')).toBe(false);
  });

  it('rejects a room request when the inbox permission is removed after connection', async () => {
    const socket = client(token());
    await connect(socket);
    await room(socket, 'page:join', { pageId: 'page-a' });
    inboxPermission = false;
    await expect(room(socket, 'page:join', { pageId: 'page-a' }))
      .resolves.toMatchObject({ success: false, code: 'INBOX_VIEW_REQUIRED' });
    expect(gateway.server.adapter.rooms.has('page:page-a')).toBe(false);
  });

  it('withholds realtime delivery and disconnects a joined socket after view revocation', async () => {
    const socket = client(token());
    await connect(socket);
    await room(socket, 'page:join', { pageId: 'page-a' });
    const received = vi.fn();
    socket.on('message:new', received);
    const disconnected = new Promise((resolve) => socket.once('disconnect', resolve));
    inboxPermission = false;
    await gateway.emitNewMessage(event);
    await disconnected;
    expect(received).not.toHaveBeenCalled();
  });

  it('rechecks session authorization before broadcasting when revocation bypasses the local listener', async () => {
    const access = token();
    const socket = client(access);
    await connect(socket);
    await room(socket, 'page:join', { pageId: 'page-a' });
    const received = vi.fn();
    socket.on('message:new', received);
    const disconnected = new Promise((resolve) => socket.once('disconnect', resolve));
    sessions.get(jwt.decode(access).sid)!.revokedAt = new Date();
    await gateway.emitNewMessage(event);
    await disconnected;
    expect(received).not.toHaveBeenCalled();
  });

  it('disconnects clients exceeding the event budget', async () => {
    const socket = client(token());
    await connect(socket);
    const disconnected = new Promise((resolve) => socket.once('disconnect', resolve));
    for (let index = 0; index < 21; index++) socket.emit('page:join', {});
    await disconnected;
    expect(pageLookup).not.toHaveBeenCalled();
  });
});

function readCookie(response: Response, name: string) {
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`));
  if (!cookie) throw new Error(`Missing ${name} cookie`);
  return cookie.slice(name.length + 1).split(';', 1)[0];
}
