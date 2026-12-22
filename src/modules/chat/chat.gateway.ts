import { Logger, OnModuleDestroy } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import cookieParser from 'cookie-parser';
import type { RequestHandler } from 'express';
import type { IncomingMessage } from 'node:http';
import type { Namespace, Socket } from 'socket.io';
import { PrismaService } from '../../database/prisma.service.js';
import { AuthService } from '../auth/auth.service.js';
import { canAccessPage, pageAccessSelect, type PageActor } from '../facebook/pages/facebook-page-access.js';
import { INBOX_VIEW_PERMISSION } from '../messages/inbox-reply-permission.js';
import { inboxRequestOrigin, isTrustedInboxOrigin } from './inbox-origin.js';
import type { ConversationUpdatedEvent, NewMessageEvent } from './types/inbox-event.types.js';

const SESSION_CHECK_MS = 15_000;
const EVENT_WINDOW_MS = 10_000;
const MAX_EVENTS_PER_WINDOW = 20;
const PAGE_ID = /^[a-zA-Z0-9_-]{1,64}$/;

function inboxConnectionError(code: 'INBOX_SESSION_INVALID' | 'INBOX_VIEW_REQUIRED' | 'INBOX_ACCESS_UNAVAILABLE') {
  return Object.assign(new Error('Unauthorized'), { data: { code } });
}

type InboxConnection = {
  sessionId: string;
  expiresAt: number;
  expiryTimer?: NodeJS.Timeout;
  eventWindowEndsAt: number;
  eventsInWindow: number;
  roomRequestPending: boolean;
};

type InboxSocket = Socket<never, Record<string, (event: NewMessageEvent | ConversationUpdatedEvent) => void>, never, {
  inbox?: InboxConnection;
}>;

@WebSocketGateway({
  namespace: '/inbox',
  path: '/socket.io',
  transports: ['polling', 'websocket'],
  allowUpgrades: true,
  connectTimeout: 5_000,
  maxHttpBufferSize: 4_096,
  cors: {
    origin: (origin: string | undefined, callback: (error: Error | null, allowed: boolean) => void) =>
      callback(null, isTrustedInboxOrigin(origin)),
    credentials: true,
    methods: ['GET', 'POST'],
  },
})
export class ChatGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy {
  @WebSocketServer()
  server: Namespace;

  private readonly logger = new Logger(ChatGateway.name);
  private stopRevocationListener?: () => void;
  private sessionCheckTimer?: NodeJS.Timeout;
  private checkingSessions = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
  ) {}

  afterInit(server: Namespace) {
    // Engine.IO middleware runs on polling requests and WebSocket upgrades.
    const parseCookies = cookieParser();
    const checkOrigin: RequestHandler = (request, response, next) => {
      if (!isTrustedInboxOrigin(inboxRequestOrigin(request.headers))) {
        response.writeHead(403);
        response.end();
        return;
      }
      parseCookies(request, response, next);
    };
    server.server.engine.use(checkOrigin);
    server.use((socket: InboxSocket, next) => {
      void this.authenticate(socket).then(
        () => next(),
        (error: unknown) => {
          const code = error instanceof Error && 'data' in error
            ? (error.data as { code?: unknown } | undefined)?.code
            : undefined;
          next(inboxConnectionError(code === 'INBOX_SESSION_INVALID' || code === 'INBOX_VIEW_REQUIRED'
            ? code : 'INBOX_ACCESS_UNAVAILABLE'));
        },
      );
    });
    this.stopRevocationListener = this.auth.onSessionRevoked((sessionId) => {
      for (const socket of server.sockets.values()) {
        if (socket.data.inbox?.sessionId === sessionId) socket.disconnect(true);
      }
    });
    this.sessionCheckTimer = setInterval(() => { void this.checkConnectedSessions(); }, SESSION_CHECK_MS);
    this.sessionCheckTimer.unref();
  }

  handleConnection(client: InboxSocket) {
    const state = client.data.inbox;
    if (!state || state.expiresAt <= Date.now()) {
      client.disconnect(true);
      return;
    }
    state.expiryTimer = setTimeout(() => client.disconnect(true), state.expiresAt - Date.now());
    state.expiryTimer.unref();

    client.use((_, next) => {
      const now = Date.now();
      if (state.eventWindowEndsAt <= now) {
        state.eventWindowEndsAt = now + EVENT_WINDOW_MS;
        state.eventsInWindow = 0;
      }
      if (state.expiresAt <= now || ++state.eventsInWindow > MAX_EVENTS_PER_WINDOW) {
        client.disconnect(true);
        return;
      }
      next();
    });
  }

  handleDisconnect(client: InboxSocket) {
    clearTimeout(client.data.inbox?.expiryTimer);
    delete client.data.inbox;
  }

  onModuleDestroy() {
    clearInterval(this.sessionCheckTimer);
    this.stopRevocationListener?.();
    this.server?.disconnectSockets(true);
  }

  @SubscribeMessage('page:join')
  joinPage(@ConnectedSocket() client: InboxSocket, @MessageBody() data: unknown) {
    return this.changePageRoom(client, data, true);
  }

  @SubscribeMessage('page:leave')
  leavePage(@ConnectedSocket() client: InboxSocket, @MessageBody() data: unknown) {
    return this.changePageRoom(client, data, false);
  }

  emitNewMessage({ pageId, conversationId, messageId, channel }: NewMessageEvent) {
    const event: NewMessageEvent = { pageId, conversationId, messageId };
    if (channel === 'messaging' || channel === 'standby') event.channel = channel;
    return this.emitToPage('message:new', event);
  }

  emitConversationUpdated({ pageId, conversationId, messageId, unseenMessageCount, reason, automation }: ConversationUpdatedEvent) {
    return this.emitToPage('conversation:updated', {
      pageId, conversationId, messageId, unseenMessageCount, reason,
      ...(automation ? { automation } : {}),
    });
  }

  private async authenticate(client: InboxSocket) {
    const { cookies } = client.request as IncomingMessage & { cookies?: { access_token?: unknown } };
    if (typeof cookies?.access_token !== 'string') throw inboxConnectionError('INBOX_SESSION_INVALID');
    const access = await this.auth.verifySessionAccessToken(cookies.access_token);
    if (!access) throw inboxConnectionError('INBOX_SESSION_INVALID');

    const sessions = await this.activeSessions([access.sessionId]);
    const session = sessions.find(({ userId }) => userId === access.userId);
    if (!session) throw inboxConnectionError('INBOX_SESSION_INVALID');
    if (!session.user.role.permissions.length) throw inboxConnectionError('INBOX_VIEW_REQUIRED');

    const expiresAt = Math.min(access.expiresAt, session.expiresAt.getTime());
    if (expiresAt <= Date.now()) throw inboxConnectionError('INBOX_SESSION_INVALID');
    client.data.inbox = {
      sessionId: session.id,
      expiresAt,
      eventWindowEndsAt: 0,
      eventsInWindow: 0,
      roomRequestPending: false,
    };
  }

  private activeSessions(sessionIds: string[]) {
    return this.prisma.refreshSession.findMany({
      where: {
        id: { in: sessionIds },
        revokedAt: null,
        expiresAt: { gt: new Date() },
        user: { status: 1 },
      },
      select: {
        id: true, userId: true, expiresAt: true,
        user: { select: { role: { select: {
          name: true,
          permissions: { where: { permission: { slug: INBOX_VIEW_PERMISSION } }, select: { permissionId: true } },
        } } } },
      },
    });
  }

  private async changePageRoom(client: InboxSocket, data: unknown, join: boolean) {
    const pageId = readPageId(data);
    if (!pageId) return { success: false, code: 'INBOX_INVALID_PAGE_ID', message: 'Invalid Page ID' };

    const state = client.data.inbox;
    if (!state || state.expiresAt <= Date.now()) {
      return { success: false, code: 'INBOX_SESSION_INVALID', message: 'Inbox session is no longer valid' };
    }
    if (state.roomRequestPending) return { success: false, code: 'INBOX_ROOM_BUSY', message: 'Room request already in progress' };

    state.roomRequestPending = true;
    const room = `page:${pageId}`;
    try {
      const [sessions, page] = await Promise.all([
        this.activeSessions([state.sessionId]),
        this.loadPage(pageId),
      ]);
      const session = sessions[0];
      if (!session || state.expiresAt <= Date.now() || !session.user.role.permissions.length) {
        await this.leaveInboxRooms(client);
        if (!session || state.expiresAt <= Date.now()) {
          return { success: false, code: 'INBOX_SESSION_INVALID', message: 'Inbox session is no longer valid' };
        }
        return { success: false, code: 'INBOX_VIEW_REQUIRED', message: 'Inbox view permission is required' };
      }
      if (!client.connected || !page || !canAccessPage({ id: session.userId, role: session.user.role.name }, page)
        || (!join && !client.rooms.has(room))) {
        return { success: false, code: 'INBOX_PAGE_DENIED', message: 'Page access denied' };
      }

      if (!join) {
        await client.leave(room);
        return { success: true };
      }
      await this.leaveInboxRooms(client, room);
      if (!client.connected || state.expiresAt <= Date.now()) {
        return { success: false, code: 'INBOX_SESSION_INVALID', message: 'Inbox session is no longer valid' };
      }
      await client.join(room);
      return { success: true, pageId };
    } catch {
      this.logger.warn('Inbox room authorization failed');
      return { success: false, code: 'INBOX_ACCESS_UNAVAILABLE', message: 'Page access unavailable' };
    } finally {
      state.roomRequestPending = false;
    }
  }

  private async leaveInboxRooms(client: InboxSocket, keep?: string) {
    for (const room of client.rooms) {
      if (room !== keep && room.startsWith('page:')) await client.leave(room);
    }
  }

  private loadPage(pageId: string) {
    return this.prisma.facebookPage.findUnique({
      where: { id: pageId },
      select: pageAccessSelect,
    });
  }

  private async checkConnectedSessions() {
    if (this.checkingSessions || !this.server.sockets.size) return;
    this.checkingSessions = true;
    const sockets = [...this.server.sockets.values()] as InboxSocket[];
    try {
      const active = await this.activeSocketSessions(sockets);
      for (const socket of sockets) {
        if (!this.activeActor(socket, active)) socket.disconnect(true);
      }
    } catch {
      this.logger.warn('Inbox session check failed');
      for (const socket of sockets) socket.disconnect(true);
    } finally {
      this.checkingSessions = false;
    }
  }

  private async emitToPage(name: 'message:new' | 'conversation:updated', event: NewMessageEvent | ConversationUpdatedEvent) {
    const room = `page:${event.pageId}`;
    const members = this.server?.adapter.rooms.get(room);
    if (!members?.size) return;
    const sockets: InboxSocket[] = [];
    for (const id of members) {
      const socket = this.server.sockets.get(id) as InboxSocket | undefined;
      if (socket) sockets.push(socket);
    }

    try {
      const [active, page] = await Promise.all([
        this.activeSocketSessions(sockets),
        this.loadPage(event.pageId),
      ]);
      for (const socket of sockets) {
        const actor = this.activeActor(socket, active);
        if (!actor) socket.disconnect(true);
        else if (!page || !canAccessPage(actor, page)) await socket.leave(room);
        else if (socket.rooms.has(room)) socket.emit(name, event);
      }
    } catch {
      this.logger.warn('Inbox event authorization failed');
    }
  }

  private async activeSocketSessions(sockets: InboxSocket[]) {
    const ids = new Set<string>();
    for (const socket of sockets) {
      if (socket.data.inbox) ids.add(socket.data.inbox.sessionId);
    }
    if (!ids.size) return new Map<string, PageActor>();
    const sessions = await this.activeSessions([...ids]);
    return new Map(sessions.filter(({ user }) => user.role.permissions.length > 0)
      .map(({ id, userId, user }) => [id, { id: userId, role: user.role.name }]));
  }

  private activeActor(socket: InboxSocket, active: Map<string, PageActor>) {
    const state = socket.data.inbox;
    if (socket.connected && state && state.expiresAt > Date.now()) return active.get(state.sessionId);
  }
}

function readPageId(data: unknown) {
  if (!data || typeof data !== 'object' || Object.keys(data).length !== 1 || !Object.hasOwn(data, 'pageId')) return;
  const { pageId } = data as { pageId: unknown };
  if (typeof pageId === 'string' && PAGE_ID.test(pageId)) return pageId;
}
