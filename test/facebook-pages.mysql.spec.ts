import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import cookieParser from 'cookie-parser';
import mariadb, { type Connection } from 'mariadb';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import request from 'supertest';
import { vi } from 'vitest';
import { seedCeoPermissions } from '../prisma/seeders/ceo-permissions.seed.js';
import { seedPermissions } from '../prisma/seeders/permission.seeder.js';
import { seedUsers } from '../prisma/seeders/user.seeder.js';
import { FacebookPagePermissions } from '../src/common/constants/permission.constants.js';
import { JwtStrategy } from '../src/common/strategies/jwt.strategy.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { AuthController } from '../src/modules/auth/auth.controller.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { ConversationsController } from '../src/modules/conversations/conversations.controller.js';
import { ConversationsService } from '../src/modules/conversations/conversations.service.js';
import { FacebookPagesController } from '../src/modules/facebook-pages/facebook-pages.controller.js';
import { FacebookPagesService } from '../src/modules/facebook-pages/facebook-pages.service.js';
import { FacebookCommentsService } from '../src/modules/facebook/comments/facebook-comments.service.js';
import { MessagingPolicyService } from '../src/modules/facebook/messaging/messaging-policy.service.js';
import { FacebookConnectAuthGuard } from '../src/modules/facebook/oauth/facebook-connect-auth.guard.js';
import { FacebookOAuthController } from '../src/modules/facebook/oauth/facebook-oauth.controller.js';
import { FacebookOAuthService } from '../src/modules/facebook/oauth/facebook-oauth.service.js';
import { FacebookPageCredentialService } from '../src/modules/facebook/pages/facebook-page-credential.service.js';
import { MembersController } from '../src/modules/members/members.controller.js';
import { MembersService } from '../src/modules/members/members.service.js';
import { MediaUploadsService } from '../src/modules/messages/media-uploads.service.js';
import { MessagesService } from '../src/modules/messages/messages.service.js';
import { UploadOperationService } from '../src/modules/messages/upload-operation.service.js';
import { RolesController } from '../src/modules/roles/roles.controller.js';
import { RolesService } from '../src/modules/roles/roles.service.js';
import { WebhooksService } from '../src/modules/webhooks/webhooks.service.js';

// Set this to a loopback MySQL URL for an account that can create disposable databases.
const databaseUrl = process.env.FACEBOOK_APPROVAL_TEST_DATABASE_URL;
const migration = '20261208120000_add_facebook_page_approval';
const appId = 'fixture-facebook-app';
const appSecret = randomBytes(32).toString('hex');
const pageToken = 'fixture-page-token';

describe.skipIf(!databaseUrl)('Facebook Page approval on MySQL', () => {
  const scratch = 'facebook_approval_test_' + randomBytes(8).toString('hex');
  let admin: Connection | undefined;
  let scratchCreated = false;
  let prisma: PrismaClient;
  let app: INestApplication;
  let jwt: JwtService;
  let credentials: FacebookPageCredentialService;
  let existingCeoRoleId: string;
  let ceo: string;
  let merchant: string;
  let other: string;
  let staff: string;
  const subscriptions = new Set<string>();
  const graphPages: Array<{ id: string; name: string; access_token: string }> =
    [];
  let failSubscribe = false;
  let beforeSubscribe: ((id: string) => Promise<void>) | undefined;
  let beforeDiscovery: (() => Promise<void>) | undefined;
  const graph = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    expect(url.origin).toBe('https://graph.facebook.com');
    if (url.pathname.endsWith('/oauth/access_token'))
      return Response.json({ access_token: 'fixture-user-token' });
    if (url.pathname.endsWith('/me/accounts')) {
      await beforeDiscovery?.();
      return Response.json({ data: graphPages });
    }
    const id = url.pathname.split('/')[2];
    expect(url.pathname).toMatch(/\/subscribed_apps$/);
    const company = ['disconnect-company', 'custom-company'].includes(id);
    const accessToken =
      init?.method === 'DELETE' && !company
        ? appId + '|' + appSecret
        : pageToken;
    expect(init?.headers).toMatchObject({
      Authorization: 'Bearer ' + accessToken,
    });
    if (init?.method === 'POST') {
      await beforeSubscribe?.(id);
      if (failSubscribe)
        return Response.json({ success: false }, { status: 502 });
      subscriptions.add(id);
      return Response.json({ success: true });
    }
    if (init?.method === 'DELETE') {
      subscriptions.delete(id);
      return Response.json({ success: true });
    }
    return Response.json({
      data: subscriptions.has(id)
        ? [
            {
              id: appId,
              subscribed_fields: [
                'messages',
                'messaging_postbacks',
                'feed',
                'standby',
              ],
            },
          ]
        : [{ id: 'another-app' }],
    });
  });

  async function createUser(role: string, name: string) {
    const { id } = await prisma.user.create({
      data: {
        name,
        username: `fixture_${randomUUID().replaceAll('-', '')}`,
        email: name + '@example.invalid',
        hashPassword: 'unused-test-value',
        role: {
          connect: { name: role },
        },
      },
      select: { id: true },
    });
    return id;
  }

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (
      url.protocol !== 'mysql:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    ) {
      throw new Error('Facebook approval tests require a loopback MySQL URL');
    }
    const connection = {
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port: Number(url.port || 3306),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
    };
    admin = await mariadb.createConnection(connection);
    await admin.query('CREATE DATABASE ' + scratch);
    scratchCreated = true;
    const sql = await mariadb.createConnection({
      ...connection,
      database: scratch,
      multipleStatements: true,
    });
    try {
      const folder = new URL('../prisma/migrations/', import.meta.url);
      const migrations = (await readdir(folder, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map(({ name }) => name)
        .sort();
      for (const name of migrations) {
        if (name === migration) break;
        await sql.query(
          await readFile(new URL(name + '/migration.sql', folder), 'utf8'),
        );
      }
      await sql.query(
        'INSERT INTO facebook_pages (id, metaPageId, name, isActive, page_access_token_encrypted, updatedAt) VALUES (?, ?, ?, true, ?, NOW()), (?, ?, ?, false, ?, NOW())',
        [
          'legacy-active',
          'legacy-meta',
          'Company active',
          'legacy-active-ciphertext',
          'legacy-inactive',
          'legacy-inactive-meta',
          'Company inactive',
          'legacy-inactive-ciphertext',
        ],
      );
      await sql.query(
        'INSERT INTO conversations (id, pageId, customerPsid, updatedAt) VALUES (?, ?, ?, NOW())',
        ['legacy-conversation', 'legacy-active', 'customer'],
      );
      for (const name of migrations.filter((name) => name >= migration)) {
        await sql.query(
          await readFile(new URL(name + '/migration.sql', folder), 'utf8'),
        );
      }
    } finally {
      await sql.end();
    }

    prisma = new PrismaClient({
      adapter: new PrismaMariaDb({
        ...connection,
        database: scratch,
        connectionLimit: 6,
      }),
    });
    const existingCeoRole = await prisma.role.create({
      data: {
        name: 'CEO',
        permissions: {
          create: {
            permission: {
              create: {
                name: 'Existing CEO permission',
                slug: 'fixture.ceo.permission',
              },
            },
          },
        },
      },
    });
    existingCeoRoleId = existingCeoRole.id;
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const table = vi
      .spyOn(console, 'table')
      .mockImplementation(() => undefined);
    try {
      await seedPermissions(prisma);
      await seedUsers(prisma);
      await seedUsers(prisma);
      await seedCeoPermissions(prisma);
    } finally {
      info.mockRestore();
      table.mockRestore();
    }
    const seededCeo = await prisma.user.findUniqueOrThrow({
      where: { email: 'ceo@gmail.com' },
    });
    ceo = seededCeo.id;
    [merchant, other, staff] = await Promise.all([
      createUser('MERCHANT', 'Merchant'),
      createUser('MERCHANT', 'Other'),
      createUser('STAFF', 'Staff'),
    ]);

    const signingKey = randomBytes(32).toString('hex');
    const config = new ConfigService({
      JWT_ACCESS_SECRET: signingKey,
      META_APP_ID: appId,
      META_APP_SECRET: appSecret,
      FACEBOOK_OAUTH_CONFIG_ID: 'fixture-config',
      FACEBOOK_OAUTH_SUCCESS_URL: 'http://localhost:3000/inbox',
      FACEBOOK_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    });
    jwt = new JwtService({
      secret: signingKey,
      signOptions: { expiresIn: '15m' },
    });
    const module = await Test.createTestingModule({
      controllers: [
        AuthController,
        FacebookPagesController,
        FacebookOAuthController,
        ConversationsController,
        RolesController,
        MembersController,
      ],
      providers: [
        FacebookPagesService,
        FacebookPageCredentialService,
        FacebookOAuthService,
        FacebookConnectAuthGuard,
        AuthService,
        JwtStrategy,
        RolesService,
        MembersService,
        { provide: ConfigService, useValue: config },
        { provide: JwtService, useValue: jwt },
        { provide: PrismaService, useValue: prisma },
        {
          provide: ConversationsService,
          useValue: new ConversationsService(
            prisma as PrismaService,
            {} as never,
            { emitConversationUpdated: vi.fn() } as never,
          ),
        },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    credentials = app.get(FacebookPageCredentialService);

    const catalog = await prisma.permission.findMany({
      where: { slug: { in: Object.values(FacebookPagePermissions) } },
      include: { roles: true },
    });
    expect(catalog).toHaveLength(7);
    for (const permission of catalog) {
      expect(permission.roles).toEqual([
        expect.objectContaining({ roleId: existingCeoRoleId }),
      ]);
    }
    await http()
      .get('/facebook-pages')
      .set('Cookie', cookie(merchant, 'MERCHANT'))
      .expect(403);
    await http()
      .get('/facebook/pages/connect')
      .set('Cookie', cookie(merchant, 'MERCHANT'))
      .expect(403);

    // Explicit CEO delegation for the connection and Inbox scenarios below.
    const inboxCatalog = await prisma.permission.findMany({
      where: { slug: { in: ['inbox.view', 'inbox.reply'] } },
      include: { roles: true },
    });
    expect(inboxCatalog).toHaveLength(2);
    for (const permission of inboxCatalog) {
      expect(permission.roles).toEqual([
        expect.objectContaining({ roleId: existingCeoRoleId }),
      ]);
    }
    const inboxPermissionIds = inboxCatalog.map(({ id }) => id);
    const roles = await prisma.role.findMany({
      where: { name: { notIn: ['CEO', 'VISITOR'] } },
    });
    const merchantActions = new Set<string>([
      FacebookPagePermissions.connect,
      FacebookPagePermissions.reconnect,
      FacebookPagePermissions.disconnect,
    ]);
    for (const role of roles) {
      const route = '/roles/' + role.id + '/permissions';
      const access = cookie(ceo, 'CEO');
      const { body } = await http()
        .get(route)
        .set('Cookie', access)
        .expect(200);
      const delegated = catalog.filter(
        ({ slug }) =>
          slug === FacebookPagePermissions.view ||
          (role.name === 'MERCHANT' && merchantActions.has(slug)),
      );
      await http()
        .put(route)
        .set('Cookie', access)
        .send({
          permissionIds: [
            ...body.permissionIds,
            ...inboxPermissionIds,
            ...delegated.map((item) => item.id),
          ],
        })
        .expect(200);
    }
    await seedPermissions(prisma);
  }, 30_000);

  beforeEach(() => {
    graph.mockClear();
    subscriptions.clear();
    graphPages.length = 0;
    beforeSubscribe = undefined;
    beforeDiscovery = undefined;
    failSubscribe = false;
    vi.stubGlobal('fetch', graph);
  });

  afterEach(() => vi.unstubAllGlobals());

  afterAll(async () => {
    try {
      await app?.close();
      await prisma?.$disconnect();
    } finally {
      if (scratchCreated) await admin?.query('DROP DATABASE ' + scratch);
      await admin?.end();
    }
  });

  function cookie(id: string, role: string) {
    return 'access_token=' + jwt.sign({ sub: id, role });
  }

  function connectPage(metaPageId: string, id = merchant, role = 'MERCHANT') {
    return credentials.saveConnectedPage(
      { metaPageId, name: metaPageId, accessToken: pageToken },
      { id, role },
    );
  }

  function getPage(metaPageId: string) {
    return prisma.facebookPage.findUniqueOrThrow({ where: { metaPageId } });
  }

  function http() {
    return request(app.getHttpServer());
  }

  it('restricts role writes and prevents assigning or taking over a CEO account', async () => {
    const adminId = await createUser('ADMIN', 'role-test-admin');
    const permission = await prisma.permission.findUniqueOrThrow({
      where: { slug: FacebookPagePermissions.approve },
    });
    const grant = `/roles/${existingCeoRoleId}/permissions`;
    await http()
      .put(grant)
      .send({ permissionIds: [permission.id] })
      .expect(401);
    await http()
      .put(grant)
      .set('Cookie', cookie(adminId, 'CEO'))
      .send({ permissionIds: [] })
      .expect(403);
    await http()
      .put(`/roles/${existingCeoRoleId}`)
      .set('Cookie', cookie(adminId, 'ADMIN'))
      .send({ name: 'Other' })
      .expect(403);
    await http()
      .post('/roles')
      .set('Cookie', cookie(merchant, 'MERCHANT'))
      .send({ name: 'Other' })
      .expect(403);
    await http()
      .delete(`/roles/${existingCeoRoleId}`)
      .set('Cookie', cookie(adminId, 'ADMIN'))
      .expect(403);
    await http()
      .patch(`/members/${adminId}`)
      .set('Cookie', cookie(adminId, 'ADMIN'))
      .send({ roleId: existingCeoRoleId })
      .expect(403);
    await http()
      .patch(`/members/${ceo}`)
      .set('Cookie', cookie(adminId, 'ADMIN'))
      .send({ password: 'OtherPassword123!' })
      .expect(403);
    const { body } = await http()
      .get(grant)
      .set('Cookie', cookie(ceo, 'CEO'))
      .expect(200);
    await http()
      .put(grant)
      .set('Cookie', cookie(ceo, 'CEO'))
      .send({ permissionIds: body.permissionIds })
      .expect(200);
  });

  it('restores a revoked CEO grant when the full CEO permission seed runs', async () => {
    await connectPage('permission-review');
    const pending = await getPage('permission-review');
    const route = '/facebook-pages/connection-requests';
    const grantRoute = `/roles/${existingCeoRoleId}/permissions`;
    const access = cookie(ceo, 'CEO');
    const { body } = await http()
      .get(grantRoute)
      .set('Cookie', access)
      .expect(200);
    const approve = await prisma.permission.findUniqueOrThrow({
      where: { slug: FacebookPagePermissions.approve },
    });
    const assign = (permissionIds: string[]) =>
      http()
        .put(grantRoute)
        .set('Cookie', access)
        .send({ permissionIds })
        .expect(200);
    try {
      await assign(
        body.permissionIds.filter((id: string) => id !== approve.id),
      );
      await seedPermissions(prisma);
      await http().get(route).set('Cookie', access).expect(200);
      await http()
        .patch(`${route}/${pending.id}/approve`)
        .set('Cookie', access)
        .expect(403);
      expect(graph).not.toHaveBeenCalled();
      expect(await getPage(pending.metaPageId)).toMatchObject({
        connectionStatus: 'PENDING',
        isActive: false,
      });
      await seedCeoPermissions(prisma);
      await seedCeoPermissions(prisma);
      const { body: restored } = await http()
        .get(grantRoute)
        .set('Cookie', access)
        .expect(200);
      expect(restored.permissionIds).toHaveLength(await prisma.permission.count());
      expect(restored.permissionIds).toContain(approve.id);
      await http()
        .patch(`${route}/${pending.id}/approve`)
        .set('Cookie', access)
        .expect(200);
    } finally {
      await assign(body.permissionIds);
    }
  });

  it('separates connect and reconnect and honors revocation during OAuth and on reseed', async () => {
    const role = await prisma.role.findUniqueOrThrow({
      where: { name: 'MERCHANT' },
      include: { permissions: { include: { permission: true } } },
    });
    const grants = await http()
      .get(`/roles/${role.id}/permissions`)
      .set('Cookie', cookie(ceo, 'CEO'))
      .expect(200);
    const original: string[] = grants.body.permissionIds;
    const setGrants = (removed: string[]) =>
      http()
        .put(`/roles/${role.id}/permissions`)
        .set('Cookie', cookie(ceo, 'CEO'))
        .send({
          permissionIds: original.filter(
            (id) =>
              !role.permissions.some(
                (grant) =>
                  grant.permissionId === id &&
                  removed.includes(grant.permission.slug),
              ),
          ),
        })
        .expect(200);
    const access = cookie(merchant, 'MERCHANT');
    const start = () =>
      http().get('/facebook/pages/connect').set('Cookie', access);
    const callback = (response: request.Response) =>
      http()
        .get('/facebook/pages/connect/callback')
        .query({
          code: 'fixture-code',
          state: new URL(response.headers.location).searchParams.get('state'),
        })
        .set(
          'Cookie',
          access +
            '; ' +
            (response.headers['set-cookie'] as unknown as string[])[0].split(
              ';',
            )[0],
        );
    try {
      await connectPage('permission-owned');
      await setGrants([FacebookPagePermissions.reconnect]);
      graphPages.push({
        id: 'permission-owned',
        name: 'Owned',
        access_token: pageToken,
      });
      await callback(await start().expect(302)).expect(
        'Location',
        /connected=0&failed=1/,
      );

      await setGrants([
        FacebookPagePermissions.connect,
        FacebookPagePermissions.view,
      ]);
      await http().get('/facebook-pages').set('Cookie', access).expect(403);
      graphPages.push({
        id: 'permission-new',
        name: 'New',
        access_token: pageToken,
      });
      await callback(await start().expect(302)).expect(
        'Location',
        /connected=1&failed=1/,
      );
      expect(
        await prisma.facebookPage.findUnique({
          where: { metaPageId: 'permission-new' },
        }),
      ).toBeNull();

      const inFlight = await start().expect(302);
      await setGrants([
        FacebookPagePermissions.connect,
        FacebookPagePermissions.reconnect,
      ]);
      await start().expect(403);
      graph.mockClear();
      await callback(inFlight).expect('Location', /facebook=error/);
      expect(graph).not.toHaveBeenCalled();
      await seedPermissions(prisma);
      await seedCeoPermissions(prisma);
      await start().expect(403);

      await setGrants([]);
      const pendingPersistence = await start().expect(302);
      beforeDiscovery = async () => {
        await setGrants([
          FacebookPagePermissions.connect,
          FacebookPagePermissions.reconnect,
        ]);
      };
      await callback(pendingPersistence).expect(
        'Location',
        /connected=0&failed=2/,
      );
      expect(
        await prisma.facebookPage.findUnique({
          where: { metaPageId: 'permission-new' },
        }),
      ).toBeNull();
    } finally {
      await setGrants([]);
    }
  });

  it('backfills existing Pages and preserves credentials, Page IDs, activity, and conversations', async () => {
    const active = await getPage('legacy-meta');
    const inactive = await getPage('legacy-inactive-meta');
    expect(active).toMatchObject({
      id: 'legacy-active',
      merchantId: null,
      isActive: true,
      connectionStatus: 'APPROVED',
      pageAccessTokenEncrypted: 'legacy-active-ciphertext',
      reviewedById: null,
      reviewedAt: null,
    });
    expect(inactive).toMatchObject({
      id: 'legacy-inactive',
      merchantId: null,
      isActive: false,
      connectionStatus: 'PENDING',
      pageAccessTokenEncrypted: 'legacy-inactive-ciphertext',
    });
    expect(
      await prisma.conversation.count({
        where: { id: 'legacy-conversation', pageId: active.id },
      }),
    ).toBe(1);
    expect(graph).not.toHaveBeenCalled();
  });

  it('preserves the seeded roles and allows the CEO to assign Inbox grants explicitly', async () => {
    const roles = await prisma.role.findMany({
      select: { id: true, name: true },
    });
    expect(roles.map(({ name }) => name).sort()).toEqual([
      'ADMIN',
      'CEO',
      'EMPLOYEE',
      'MANAGER',
      'MERCHANT',
      'STAFF',
      'SUPERVISOR',
      'VISITOR',
    ]);
    expect(roles.find(({ name }) => name === 'CEO')?.id).toBe(
      existingCeoRoleId,
    );
    const existingGrants = await prisma.rolePermission.count({
      where: {
        roleId: existingCeoRoleId,
        permission: { slug: 'fixture.ceo.permission' },
      },
    });
    expect(existingGrants).toBe(1);
    const grants = await prisma.rolePermission.findMany({
      where: {
        role: { name: { in: ['CEO', 'MERCHANT'] } },
        permission: { slug: 'inbox.reply' },
      },
      select: { role: { select: { name: true } } },
    });
    expect(grants.map(({ role }) => role.name).sort()).toEqual([
      'CEO',
      'MERCHANT',
    ]);
  });

  it.each(['CEO', 'MERCHANT'])(
    'runs the existing OAuth redirect flow for %s with role-appropriate persistence',
    async (role) => {
      const id = role === 'CEO' ? ceo : merchant;
      const metaId = 'oauth-' + role;
      graphPages.push({
        id: metaId,
        name: 'OAuth Page',
        access_token: pageToken,
      });
      const access = cookie(id, role);
      const start = await http()
        .get('/facebook/pages/connect')
        .set('Cookie', access)
        .expect(302);
      const state = new URL(start.headers.location).searchParams.get('state')!;
      const stateCookie = (
        start.headers['set-cookie'] as unknown as string[]
      )[0].split(';')[0];
      const callback = () =>
        http()
          .get('/facebook/pages/connect/callback')
          .query({ code: 'fixture-code', state });
      await callback()
        .set('Cookie', cookie(other, 'MERCHANT') + '; ' + stateCookie)
        .expect(302)
        .expect('Location', /facebook=error/);
      await callback()
        .set('Cookie', access)
        .expect(302)
        .expect('Location', /facebook=error/);
      expect(graph).not.toHaveBeenCalled();

      await callback()
        .set('Cookie', access + '; ' + stateCookie)
        .expect(302)
        .expect(
          'Location',
          'http://localhost:3000/inbox?facebook=connected&connected=1&failed=0',
        );
      const page = await getPage(metaId);
      expect(page).toMatchObject({
        merchantId: role === 'CEO' ? null : id,
        connectionStatus: role === 'CEO' ? 'APPROVED' : 'PENDING',
        isActive: role === 'CEO',
      });
      expect(page.pageAccessTokenEncrypted).toEqual(expect.any(String));
      expect(page.pageAccessTokenEncrypted).not.toContain(pageToken);
      expect(subscriptions.has(metaId)).toBe(role === 'CEO');
      const operations = graph.mock.calls.filter(([url]) =>
        new URL(url).pathname.endsWith('/subscribed_apps'),
      );
      expect(operations.map(([, init]) => init?.method ?? 'GET')).toEqual(
        role === 'CEO' ? ['POST', 'GET'] : [],
      );
    },
  );

  it('reports a failed CEO connection when every discovered Page belongs to a merchant', async () => {
    await connectPage('merchant-reserved');
    const pending = await getPage('merchant-reserved');
    graphPages.push({
      id: pending.metaPageId,
      name: pending.name,
      access_token: pageToken,
    });
    const access = cookie(ceo, 'CEO');
    const start = await http()
      .get('/facebook/pages/connect')
      .set('Cookie', access)
      .expect(302);
    const state = new URL(start.headers.location).searchParams.get('state')!;
    const stateCookie = (
      start.headers['set-cookie'] as unknown as string[]
    )[0].split(';')[0];
    await http()
      .get('/facebook/pages/connect/callback')
      .query({ code: 'fixture-code', state })
      .set('Cookie', access + '; ' + stateCookie)
      .expect(302)
      .expect(
        'Location',
        'http://localhost:3000/inbox?facebook=error&connected=0&failed=1',
      );
    expect(await getPage('merchant-reserved')).toMatchObject({
      merchantId: merchant,
      connectionStatus: 'PENDING',
      isActive: false,
      pageAccessTokenEncrypted: pending.pageAccessTokenEncrypted,
    });
    expect(subscriptions.size).toBe(0);
  });

  it('leaves a new company Page inactive if subscription fails', async () => {
    failSubscribe = true;
    await expect(connectPage('ceo-failed', ceo, 'CEO')).resolves.toBe(false);
    expect(await getPage('ceo-failed')).toMatchObject({
      merchantId: null,
      isActive: false,
      connectionStatus: 'APPROVED',
    });
  });

  it('renews an approved merchant credential only for its owner and preserves the CEO review', async () => {
    await connectPage('merchant-renew');
    const pending = await getPage('merchant-renew');
    await credentials.review(pending.id, ceo, 'APPROVED', 'Reviewed');
    const approved = await getPage('merchant-renew');
    graph.mockClear();
    await expect(connectPage('merchant-renew', other)).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      connectPage('merchant-renew', ceo, 'CEO'),
    ).rejects.toMatchObject({ status: 409 });
    expect(graph).not.toHaveBeenCalled();
    graph.mockResolvedValueOnce(
      Response.json({ error: { code: 190 } }, { status: 400 }),
    );
    await expect(connectPage('merchant-renew')).rejects.toMatchObject({
      status: 502,
    });
    expect((await getPage('merchant-renew')).pageAccessTokenEncrypted).toBe(
      approved.pageAccessTokenEncrypted,
    );
    await expect(connectPage('merchant-renew')).resolves.toBe(true);
    const renewed = await getPage('merchant-renew');
    expect(renewed).toMatchObject({
      connectionStatus: 'APPROVED',
      isActive: true,
      merchantId: merchant,
      reviewedById: ceo,
      reviewedAt: approved.reviewedAt,
      reviewNote: 'Reviewed',
    });
    expect(renewed.pageAccessTokenEncrypted).not.toBe(
      approved.pageAccessTokenEncrypted,
    );
    expect(graph.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual([
      'GET',
      'GET',
    ]);
  });

  it('keeps a merchant pending when Meta access is revoked and permits a fresh request and approval', async () => {
    await connectPage('revoked');
    const pending = await getPage('revoked');
    graph.mockResolvedValueOnce(
      Response.json({ error: { code: 190 } }, { status: 400 }),
    );
    await expect(
      credentials.review(pending.id, ceo, 'APPROVED'),
    ).rejects.toMatchObject({ status: 502 });
    expect(await getPage('revoked')).toMatchObject({
      connectionStatus: 'PENDING',
      isActive: false,
      reviewedById: null,
      pageAccessTokenEncrypted: pending.pageAccessTokenEncrypted,
    });
    await connectPage('revoked');
    await credentials.review(pending.id, ceo, 'APPROVED');
    const approved = await getPage('revoked');
    graph
      .mockResolvedValueOnce(Response.json({ data: [{ id: appId }] }))
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(
        Response.json({ error: { code: 190 } }, { status: 400 }),
      );
    await expect(
      credentials.review(pending.id, ceo, 'REJECTED'),
    ).rejects.toMatchObject({ status: 502 });
    expect(await getPage('revoked')).toMatchObject({
      connectionStatus: 'APPROVED',
      isActive: true,
      pageAccessTokenEncrypted: approved.pageAccessTokenEncrypted,
    });
  });

  it('enforces ownership across rejected, pending and approved Pages and concurrent first claims', async () => {
    const attempts = await Promise.allSettled([
      connectPage('contested'),
      connectPage('contested', other),
    ]);
    expect(
      attempts.filter(({ status }) => status === 'fulfilled'),
    ).toHaveLength(1);
    expect(attempts.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: { status: 409 },
    });
    const pending = await getPage('contested');
    const loser = pending.merchantId === merchant ? other : merchant;
    await expect(connectPage('contested', loser)).rejects.toMatchObject({
      status: 409,
    });
    await expect(connectPage('legacy-meta')).rejects.toMatchObject({
      status: 409,
    });
    await credentials.review(pending.id, ceo, 'APPROVED');
    await expect(connectPage('contested', loser)).rejects.toMatchObject({
      status: 409,
    });
    await expect(connectPage('contested', ceo, 'CEO')).rejects.toMatchObject({
      status: 409,
    });
    await credentials.review(pending.id, ceo, 'REJECTED', 'Review note');
    await expect(connectPage('contested', loser)).rejects.toMatchObject({
      status: 409,
    });
    await expect(connectPage('contested', pending.merchantId!)).resolves.toBe(
      true,
    );
    const reopened = await getPage('contested');
    expect(reopened).toMatchObject({
      merchantId: pending.merchantId,
      isActive: false,
      connectionStatus: 'PENDING',
      reviewedById: null,
      reviewedAt: null,
      reviewNote: null,
      pageAccessTokenEncrypted: expect.any(String),
    });
    expect(reopened.pageAccessTokenEncrypted).not.toBe(
      pending.pageAccessTokenEncrypted,
    );
  });

  it('authorizes review routes, keeps a failed approval retryable, and subscribes once on concurrent approval', async () => {
    await connectPage('approve');
    const pending = await getPage('approve');
    const approve =
      '/facebook-pages/connection-requests/' + pending.id + '/approve';
    await http().patch(approve).expect(401);
    await http()
      .patch(approve)
      .set('Cookie', cookie(merchant, 'MERCHANT'))
      .expect(403);
    await http().patch(approve).set('Cookie', cookie(staff, 'CEO')).expect(403);
    await http()
      .patch(approve)
      .set('Cookie', cookie(ceo, 'CEO'))
      .send({ note: 'n'.repeat(501) })
      .expect(400);
    expect(graph).not.toHaveBeenCalled();
    failSubscribe = true;
    await http().patch(approve).set('Cookie', cookie(ceo, 'CEO')).expect(502);
    expect(await getPage('approve')).toMatchObject({
      connectionStatus: 'PENDING',
      isActive: false,
      pageAccessTokenEncrypted: pending.pageAccessTokenEncrypted,
      reviewedById: null,
      reviewedAt: null,
      reviewNote: null,
    });
    failSubscribe = false;
    beforeSubscribe = async () => {
      expect(await getPage('approve')).toMatchObject({
        connectionStatus: 'PENDING',
        isActive: false,
      });
    };
    const calls = () =>
      graph.mock.calls.filter(([, init]) => init?.method === 'POST').length;
    const results = await Promise.all(
      [1, 2].map(() =>
        http()
          .patch(approve)
          .set('Cookie', cookie(ceo, 'CEO'))
          .send({ note: 'Verified' }),
      ),
    );
    expect(results.map(({ status }) => status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
    expect(calls()).toBe(2); // One failed attempt and one successful subscription.
    const approved = results.find(({ status }) => status === 200)!.body;
    expect(approved).toMatchObject({
      connectionStatus: 'APPROVED',
      isActive: true,
      reviewedById: ceo,
      reviewedAt: expect.any(String),
      reviewNote: 'Verified',
    });
    expect(approved).not.toHaveProperty('pageAccessTokenEncrypted');
    expect(subscriptions.has('approve')).toBe(true);
  });

  it('rejects only merchant requests, checks the app subscription, and clears the credential', async () => {
    await connectPage('reject-pending');
    const pending = await getPage('reject-pending');
    const reject =
      '/facebook-pages/connection-requests/' + pending.id + '/reject';
    await http()
      .patch(reject)
      .set('Cookie', cookie(merchant, 'MERCHANT'))
      .expect(403);
    await http()
      .patch('/facebook-pages/connection-requests/legacy-active/reject')
      .set('Cookie', cookie(ceo, 'CEO'))
      .expect(404);
    expect(graph).not.toHaveBeenCalled();
    await http()
      .patch(reject)
      .set('Cookie', cookie(ceo, 'CEO'))
      .send({ note: 'Declined' })
      .expect(200);
    await http().patch(reject).set('Cookie', cookie(ceo, 'CEO')).expect(409);
    await http()
      .patch(reject.replace('/reject', '/approve'))
      .set('Cookie', cookie(ceo, 'CEO'))
      .expect(409);
    expect(graph.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual([
      'GET',
    ]);
    expect(await getPage('reject-pending')).toMatchObject({
      connectionStatus: 'REJECTED',
      isActive: false,
      pageAccessTokenEncrypted: null,
      reviewedById: ceo,
      reviewedAt: expect.any(Date),
      reviewNote: 'Declined',
    });
    await expect(credentials.resolve('reject-pending')).rejects.toMatchObject({
      status: 503,
    });

    await connectPage('reject-subscribed');
    const subscribed = await getPage('reject-subscribed');
    await credentials.review(subscribed.id, ceo, 'APPROVED');
    await http()
      .patch('/facebook-pages/connection-requests/' + subscribed.id + '/reject')
      .set('Cookie', cookie(ceo, 'CEO'))
      .expect(200);
    expect(graph.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual([
      'GET',
      'POST',
      'GET',
      'GET',
      'DELETE',
      'GET',
    ]);
    expect(subscriptions.has('reject-subscribed')).toBe(false);
    expect(
      (await getPage('reject-subscribed')).pageAccessTokenEncrypted,
    ).toBeNull();
  });

  it('filters inbox and request lists for each actor and blocks conversation IDs across owners', async () => {
    await connectPage('list-own');
    await connectPage('list-other', other);
    await connectPage('list-pending');
    await connectPage('list-rejected');
    await connectPage('list-inactive');
    const own = await getPage('list-own');
    const pending = await getPage('list-pending');
    for (const metaId of ['list-own', 'list-other', 'list-inactive']) {
      await credentials.review((await getPage(metaId)).id, ceo, 'APPROVED');
    }
    await credentials.review(
      (await getPage('list-rejected')).id,
      ceo,
      'REJECTED',
    );
    await credentials.disconnect((await getPage('list-inactive')).id, merchant);
    const conversation = await prisma.conversation.create({
      data: { pageId: own.id, customerPsid: 'customer-own' },
    });
    await http().get('/facebook-pages').expect(401);
    for (const [id, role, expected, excluded] of [
      [
        ceo,
        'CEO',
        ['legacy-meta', 'list-own', 'list-other'],
        ['legacy-inactive-meta'],
      ],
      [
        merchant,
        'MERCHANT',
        ['list-own'],
        ['legacy-meta', 'legacy-inactive-meta', 'list-other'],
      ],
      [
        other,
        'MERCHANT',
        ['list-other'],
        ['legacy-meta', 'legacy-inactive-meta', 'list-own'],
      ],
      [
        staff,
        'STAFF',
        ['legacy-meta'],
        ['legacy-inactive-meta', 'list-own', 'list-other'],
      ],
    ] as const) {
      const response = await http()
        .get('/facebook-pages')
        .set('Cookie', cookie(id, role))
        .expect(200);
      const pages = response.body.map(
        ({ metaPageId }: { metaPageId: string }) => metaPageId,
      );
      expect(pages).toEqual(expect.arrayContaining([...expected]));
      for (const hidden of [
        ...excluded,
        'list-pending',
        'list-rejected',
        'list-inactive',
      ])
        expect(pages).not.toContain(hidden);
    }
    const requests = await http()
      .get('/facebook-pages/my-connection-requests')
      .set('Cookie', cookie(merchant, 'MERCHANT'))
      .expect(200);
    expect(requests.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          metaPageId: 'list-own',
          connectionStatus: 'APPROVED',
        }),
        expect.objectContaining({
          metaPageId: 'list-pending',
          connectionStatus: 'PENDING',
        }),
        expect.objectContaining({
          metaPageId: 'list-rejected',
          connectionStatus: 'REJECTED',
        }),
      ]),
    );
    for (const row of requests.body) {
      expect(row.merchantId).toBe(merchant);
      expect(row).not.toHaveProperty('pageAccessTokenEncrypted');
    }
    await http()
      .get('/facebook-pages/connection-requests')
      .set('Cookie', cookie(merchant, 'MERCHANT'))
      .expect(403);
    const filtered = await http()
      .get('/facebook-pages/connection-requests')
      .query({ status: 'REJECTED' })
      .set('Cookie', cookie(ceo, 'CEO'))
      .expect(200);
    expect(filtered.body.length).toBeGreaterThan(0);
    for (const row of filtered.body) {
      expect(row.connectionStatus).toBe('REJECTED');
      expect(row.merchantId).not.toBeNull();
      expect(row).not.toHaveProperty('pageAccessTokenEncrypted');
    }
    const conversations = new ConversationsService(
      prisma as PrismaService,
      {} as never,
      {} as never,
    );
    await expect(
      conversations.findMessages(conversation.id, merchant),
    ).resolves.toEqual([]);
    await expect(
      conversations.findMessages(conversation.id, ceo),
    ).resolves.toEqual([]);
    await expect(
      conversations.findMessages(conversation.id, other),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      conversations.findMessages(conversation.id, staff),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      conversations.findMessages('legacy-conversation', staff),
    ).resolves.toEqual([]);
    await expect(
      conversations.findMessages('legacy-conversation', merchant),
    ).rejects.toMatchObject({ status: 404 });
    await http()
      .get('/facebook-pages/' + pending.id + '/conversation-metrics')
      .set('Cookie', cookie(merchant, 'MERCHANT'))
      .expect(404);
  });

  it('applies the same Page scope to the inbox list, conversation history, metrics, replies and uploads', async () => {
    const pages = [
      await getPage('legacy-meta'),
      ...(await Promise.all(
        (
          [
            {
              metaPageId: 'scope-own',
              merchantId: merchant,
              connectionStatus: 'APPROVED',
              isActive: true,
            },
            {
              metaPageId: 'scope-other',
              merchantId: other,
              connectionStatus: 'APPROVED',
              isActive: true,
            },
            {
              metaPageId: 'scope-pending',
              merchantId: merchant,
              connectionStatus: 'PENDING',
              isActive: false,
            },
          ] as const
        ).map((page) =>
          prisma.facebookPage.create({
            data: { ...page, name: page.metaPageId },
          }),
        ),
      )),
    ];
    const conversations = await Promise.all(
      pages.map((page) =>
        prisma.conversation.create({
          data: { pageId: page.id, customerPsid: 'scope-customer' },
        }),
      ),
    );
    const staffRoles = ['ADMIN', 'STAFF', 'SUPERVISOR', 'MANAGER', 'EMPLOYEE'];
    const staffActors = await Promise.all(
      staffRoles.map(async (role) => ({
        id: await createUser(role, 'Scope-' + role),
        role,
        allowed: [0],
      })),
    );
    const unknownRole = 'UNKNOWN_INBOX_ROLE';
    await prisma.role.create({
      data: {
        name: unknownRole,
        permissions: {
          create: ['inbox.view', 'inbox.reply'].map((slug) => ({
            permission: { connect: { slug } },
          })),
        },
      },
    });
    const unknown = await createUser(unknownRole, 'Scope-unknown');
    const actors = [
      ...staffActors,
      { id: merchant, role: 'MERCHANT', allowed: [1] },
      { id: other, role: 'MERCHANT', allowed: [2] },
      { id: ceo, role: 'CEO', allowed: [0, 1, 2] },
      { id: unknown, role: unknownRole, allowed: [] },
    ];
    const sendMessage = vi.fn(async () => ({ message_id: randomUUID() }));
    const storeAll = vi.fn(async () => [
      {
        fileName: 'photo.png',
        originalName: 'photo.png',
        mimeType: 'image/png',
        size: 8,
        type: 'image',
      },
    ]);
    const operations = new UploadOperationService();
    const messages = new MessagesService(
      prisma as PrismaService,
      { emitNewMessage: vi.fn() } as never,
      {} as never,
      { sendMessage } as never,
      {} as never,
      operations,
      {
        requireManualReply: async () => ({
          messaging: { messaging_type: 'RESPONSE' },
        }),
      } as never,
    );
    const uploads = new MediaUploadsService(
      prisma as PrismaService,
      messages,
      { storeAll } as never,
      operations,
    );

    for (const { id, role, allowed } of actors) {
      const access = cookie(id, role);
      const { body } = await http()
        .get('/facebook-pages')
        .set('Cookie', access)
        .expect(role === unknownRole ? 403 : 200);
      const listed = new Set(
        role === unknownRole ? [] : body.map((page: { id: string }) => page.id),
      );
      for (const [index, page] of pages.entries()) {
        const canAccess = allowed.includes(index);
        const status = canAccess ? 200 : 404;
        const { id: conversationId } = conversations[index];
        expect(listed.has(page.id)).toBe(canAccess);
        await http()
          .get('/conversations/' + conversationId + '/messages')
          .set('Cookie', access)
          .expect(status);
        await http()
          .get('/conversations/' + conversationId + '/messages/oldest-unseen')
          .set('Cookie', access)
          .expect(status);
        await http()
          .get('/facebook-pages/' + page.id + '/conversation-metrics')
          .set('Cookie', access)
          .expect(status);

        sendMessage.mockClear();
        storeAll.mockClear();
        const reply = messages.sendMessage(
          conversationId,
          { text: 'Scope reply' },
          id,
        );
        const upload = () =>
          uploads.create(conversationId, [], 'image', id, randomUUID());
        if (canAccess) {
          await expect(reply).resolves.toMatchObject({
            conversationId,
            agentId: id,
          });
          await expect(upload()).resolves.toMatchObject({ status: 'READY' });
          expect(sendMessage).toHaveBeenCalledWith(
            expect.objectContaining({ pageMetaId: page.metaPageId }),
          );
          expect(storeAll).toHaveBeenCalledOnce();
        } else {
          await expect(reply).rejects.toMatchObject({ status: 404 });
          await expect(upload()).rejects.toMatchObject({ status: 404 });
          expect(sendMessage).not.toHaveBeenCalled();
          expect(storeAll).not.toHaveBeenCalled();
        }
      }
    }

    const missingUserId = 'access_token=' + jwt.sign({ role: 'CEO' });
    await http()
      .get('/facebook-pages')
      .set('Cookie', missingUserId)
      .expect(403);
  }, 15_000);

  it.each(['messaging', 'standby'] as const)(
    'persists %s once across redelivery and emits after commit',
    async (channel) => {
      const metaPageId = 'inbound-' + channel;
      await connectPage(metaPageId, ceo, 'CEO');
      const page = await getPage(metaPageId);
      graph.mockClear();
      const config = new ConfigService();
      const policy = new MessagingPolicyService(
        prisma as PrismaService,
        config,
      );
      const gateway = {
        emitNewMessage: vi.fn(),
        emitConversationUpdated: vi.fn(),
      };
      const sendMessage = vi.fn();
      const service = new MessagesService(
        prisma as PrismaService,
        gateway as never,
        { getUserProfile: async () => null } as never,
        { sendMessage } as never,
        {} as never,
        {} as never,
        policy,
      );
      const webhooks = new WebhooksService(
        config,
        service,
        new FacebookCommentsService(),
      );
      const mid = 'mid.' + channel;
      const event = {
        sender: { id: 'customer' },
        recipient: { id: metaPageId },
        timestamp: Date.now(),
        message: { mid, text: 'Inbound text' },
      };
      const deliver = (source: 'messaging' | 'standby') =>
        webhooks.handleWebhook({
          object: 'page',
          entry: [{ id: metaPageId, time: event.timestamp, [source]: [event] }],
        });
      await deliver(channel);
      await deliver(channel === 'standby' ? 'messaging' : 'standby');
      const rows = await prisma.message.findMany({
        where: { metaMessageId: mid },
        include: { conversation: true },
      });
      expect(rows).toHaveLength(1);
      const [saved] = rows;
      expect(saved).toMatchObject({
        senderType: 'CUSTOMER',
        senderId: 'customer',
        text: event.message.text,
        sentAt: new Date(event.timestamp),
        conversation: {
          pageId: page.id,
          customerPsid: 'customer',
          lastMessage: event.message.text,
        },
      });
      const ids = {
        pageId: page.id,
        conversationId: saved.conversationId,
        messageId: saved.id,
      };
      expect(gateway.emitNewMessage).toHaveBeenCalledExactlyOnceWith({
        ...ids,
        channel,
      });
      expect(gateway.emitConversationUpdated).toHaveBeenCalledExactlyOnceWith({
        ...ids,
        reason: 'COMMUNICATION',
      });
      expect(sendMessage).not.toHaveBeenCalled();
      expect(graph).not.toHaveBeenCalled();
      await expect(
        policy.resolve({
          conversationId: saved.conversationId,
          agentId: ceo,
          purpose: 'automated',
        }),
      ).resolves.toMatchObject({
        canSend: false,
        messaging: null,
        reason: 'FACEBOOK_THREAD_CONTROL_REQUIRED',
      });
      await expect(
        policy.requireManualReply(saved.conversationId, ceo),
      ).resolves.toMatchObject({ canSend: true });
    },
  );

  it('preserves the disconnect route and enforces company and merchant ownership', async () => {
    for (const [id, role] of [
      [merchant, 'MERCHANT'],
      [ceo, 'CEO'],
    ]) {
      const metaId = 'disconnect-' + role;
      await connectPage(metaId);
      const page = await getPage(metaId);
      await credentials.review(page.id, ceo, 'APPROVED');
      const route = '/facebook-pages/' + page.id + '/disconnect';
      await http()
        .patch(route)
        .set('Cookie', cookie(other, 'MERCHANT'))
        .expect(404);
      await http()
        .patch(route)
        .set('Cookie', cookie(staff, 'STAFF'))
        .expect(403);
      await http().patch(route).set('Cookie', cookie(id, role)).expect(200);
      expect(await getPage(metaId)).toMatchObject({
        isActive: false,
        pageAccessTokenEncrypted: null,
        merchantId: merchant,
      });
      expect(subscriptions.has(metaId)).toBe(false);
    }
    await connectPage('disconnect-company', ceo, 'CEO');
    const company = await getPage('disconnect-company');
    const route = '/facebook-pages/' + company.id + '/disconnect';
    await http()
      .patch(route)
      .set('Cookie', cookie(merchant, 'MERCHANT'))
      .expect(404);
    await http().patch(route).set('Cookie', cookie(staff, 'STAFF')).expect(403);
    await http().patch(route).set('Cookie', cookie(ceo, 'CEO')).expect(200);
    expect(await getPage('disconnect-company')).toMatchObject({
      isActive: false,
      pageAccessTokenEncrypted: null,
      merchantId: null,
    });
  });

  it('refreshes /auth/me grants and scopes a new role to Company Page management', async () => {
    const owner = cookie(ceo, 'CEO');
    const { body: role } = await http()
      .post('/roles')
      .set('Cookie', owner)
      .send({ name: 'CUSTOMER_SERVICE' })
      .expect(201);
    const userId = await createUser(role.name, 'custom-page-manager');
    const access = cookie(userId, role.name);
    const me = () => http().get('/auth/me').set('Cookie', access).expect(200);
    const list = () => http().get('/facebook-pages').set('Cookie', access);
    const start = () =>
      http().get('/facebook/pages/connect').set('Cookie', access);
    const catalog = await prisma.permission.findMany({
      where: { slug: { in: Object.values(FacebookPagePermissions) } },
    });
    const assign = (slugs: string[]) =>
      http()
        .put('/roles/' + role.id + '/permissions')
        .set('Cookie', owner)
        .send({
          permissionIds: catalog
            .filter((item) => slugs.includes(item.slug))
            .map((item) => item.id),
        })
        .expect(200);
    await http().get('/auth/me').expect(401);
    expect((await me()).body).toMatchObject({
      id: userId,
      role: role.name,
      roleId: role.id,
      permissions: [],
    });
    await list().expect(403);
    await assign([FacebookPagePermissions.view]);
    await start().expect(403);
    await connectPage('custom-merchant');
    const foreign = await getPage('custom-merchant');
    await credentials.review(foreign.id, ceo, 'APPROVED');
    const visible = (await list().expect(200)).body.map(
      (page: { id: string }) => page.id,
    );
    expect(visible).toContain('legacy-active');
    expect(visible).not.toContain(foreign.id);
    await http()
      .get('/conversations/legacy-conversation/messages')
      .set('Cookie', access)
      .expect(403);

    await assign(Object.values(FacebookPagePermissions));
    expect((await me()).body.permissions.sort()).toEqual(
      Object.values(FacebookPagePermissions).sort(),
    );
    const requests = '/facebook-pages/connection-requests';
    await http().get(requests).set('Cookie', access).expect(403);
    for (const action of ['approve', 'reject']) {
      await http()
        .patch(requests + '/' + foreign.id + '/' + action)
        .set('Cookie', access)
        .expect(403);
    }
    await http()
      .patch('/facebook-pages/' + foreign.id + '/disconnect')
      .set('Cookie', access)
      .expect(404);
    graphPages.push(
      { id: foreign.metaPageId, name: 'Foreign', access_token: pageToken },
      { id: 'custom-company', name: 'Company', access_token: pageToken },
    );
    for (const name of ['Company', 'Renewed']) {
      graphPages[1].name = name;
      const redirect = await start().expect(302);
      const state = new URL(redirect.headers.location).searchParams.get(
        'state',
      );
      const stateCookie = (
        redirect.headers['set-cookie'] as unknown as string[]
      )[0].split(';')[0];
      await http()
        .get('/facebook/pages/connect/callback')
        .query({ state, code: 'fixture-code' })
        .set('Cookie', access + '; ' + stateCookie)
        .expect(302)
        .expect('Location', /connected=1&failed=1/);
      expect(await getPage('custom-company')).toMatchObject({
        merchantId: null,
        isActive: true,
        name,
      });
    }
    const company = await getPage('custom-company');
    const disconnect = () =>
      http()
        .patch('/facebook-pages/' + company.id + '/disconnect')
        .set('Cookie', access);
    await assign([]);
    expect((await me()).body.permissions).toEqual([]);
    await list().expect(403);
    await start().expect(403);
    await disconnect().expect(403);
    await assign([FacebookPagePermissions.disconnect]);
    await disconnect().expect(200);
  });

  it('requires Inbox view for reads and both grants for writes, independently of Page management', async () => {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: 'STAFF' } });
    const access = cookie(staff, 'STAFF');
    const owner = cookie(ceo, 'CEO');
    const rolePath = '/roles/' + role.id + '/permissions';
    const { body: original } = await http().get(rolePath).set('Cookie', owner).expect(200);
    const [view, reply, legacy] = await Promise.all([
      prisma.permission.findUniqueOrThrow({ where: { slug: 'inbox.view' } }),
      prisma.permission.findUniqueOrThrow({ where: { slug: 'inbox.reply' } }),
      prisma.permission.create({ data: { slug: 'messages.send', name: 'Legacy send' } }),
    ]);
    const assign = (permissionIds: string[]) =>
      http().put(rolePath).set('Cookie', owner).send({ permissionIds });
    const inbox = () => http().get('/facebook-pages/inbox').set('Cookie', access);
    const history = () => http().get('/conversations/legacy-conversation/messages').set('Cookie', access);
    const sales = () => http().patch('/conversations/legacy-conversation/sales-status')
      .set('Cookie', access).send({ salesStatus: 'CLOSE_WIN' });
    try {
      for (const { id } of [reply, legacy]) {
        await assign([id]).expect(400).expect(({ body }) => expect(body.code).toBe('INBOX_VIEW_REQUIRED'));
      }
      await assign([]).expect(200);
      await inbox().expect(403);
      await history().expect(403);
      await sales().expect(403);
      // A pre-existing legacy reply-only assignment also fails at runtime.
      await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: legacy.id } });
      await inbox().expect(403);
      await sales().expect(403);

      await assign([view.id]).expect(200);
      await inbox().expect(200).expect(({ body }) =>
        expect(body).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'legacy-active' })])));
      await http().get('/facebook-pages').set('Cookie', access).expect(403);
      await history().expect(200);
      await sales().expect(403);
      await http().get('/conversations/legacy-conversation/messages')
        .set('Cookie', cookie(merchant, 'MERCHANT')).expect(404);
      for (const { id } of [reply, legacy]) {
        await assign([view.id, id]).expect(200);
        await sales().expect(200);
      }
      await assign([view.id]).expect(200);
      await history().expect(200);
      await sales().expect(403);
      await assign([]).expect(200);
      await history().expect(403);
      await seedUsers(prisma);
      await seedCeoPermissions(prisma);
      await inbox().expect(403);
    } finally {
      await assign(original.permissionIds).expect(200);
    }
  });
});
