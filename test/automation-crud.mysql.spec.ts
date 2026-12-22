import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import cookieParser from 'cookie-parser';
import mariadb, { type Connection } from 'mariadb';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { seedPermissions } from '../prisma/seeders/permission.seeder.js';
import { seedCeoPermissions } from '../prisma/seeders/ceo-permissions.seed.js';
import { AutomationPermissions } from '../src/common/constants/permission.constants.js';
import { JwtStrategy } from '../src/common/strategies/jwt.strategy.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { AutomationMediaService } from '../src/modules/automation/automation-media.service.js';
import { AutomationRoutingService } from '../src/modules/automation/automation-routing.service.js';
import { AutomationModule } from '../src/modules/automation/automation.module.js';
import type { DeliveryResult } from '../src/modules/automation/execution/automation-execution.service.js';
import {
  AutomationExecutionService,
  TestAutomationDeliveryAdapter,
} from '../src/modules/automation/execution/automation-execution.service.js';
import {
  MessengerAutomationDelivery,
  MessengerAutomationScope,
} from '../src/modules/automation/execution/messenger-automation-live.service.js';
import { ChatGateway } from '../src/modules/chat/chat.gateway.js';
import { FacebookSendService } from '../src/modules/facebook/messaging/facebook-send.service.js';
import { MessagesModule } from '../src/modules/messages/messages.module.js';
import { MessagesService } from '../src/modules/messages/messages.service.js';
import { RolesController } from '../src/modules/roles/roles.controller.js';
import { RolesService } from '../src/modules/roles/roles.service.js';

const databaseUrl = process.env.MESSENGER_AUTOMATION_TEST_DATABASE_URL;
const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const graph = {
  nodes: [{ id: 'welcome', type: 'text', data: { text: 'Original' } }],
  edges: [],
};
const triggers = [
  {
    kind: 'KEYWORD',
    keyword: 'Hi',
    matchMode: 'EXACT',
    entryNodeId: 'welcome',
  },
  { kind: 'DEFAULT_REPLY', entryNodeId: 'welcome' },
];

describe.skipIf(!databaseUrl)(
  'Messenger automation CRUD with JWT and MySQL',
  () => {
    const scratch = 'automation_crud_test_' + randomBytes(8).toString('hex');
    let admin: Connection;
    let created = false;
    let app: INestApplication;
    let prisma: PrismaClient;
    let jwt: JwtService;
    const actors: Record<string, string> = {};

    beforeAll(async () => {
      const url = new URL(databaseUrl!);
      if (
        url.protocol !== 'mysql:' ||
        !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      ) {
        throw new Error('Automation CRUD tests require loopback MySQL');
      }
      const connection = {
        host: url.hostname.replace(/^\[|\]$/g, ''),
        port: Number(url.port || 3306),
        user: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
      };
      admin = await mariadb.createConnection(connection);
      await admin.query('CREATE DATABASE ' + scratch);
      created = true;
      url.pathname = '/' + scratch;
      const migrated = spawnSync(
        process.execPath,
        [
          'node_modules/prisma/build/index.js',
          'migrate',
          'deploy',
          '--config',
          'prisma7.config.ts',
        ],
        {
          cwd: repoRoot,
          encoding: 'utf8',
          timeout: 70_000,
          env: { ...process.env, DATABASE_URL: url.toString() },
        },
      );
      if (migrated.status !== 0)
        throw new Error(
          'Automation API fixture migration failed: ' + migrated.stderr,
        );
      prisma = new PrismaClient({
        adapter: new PrismaMariaDb({
          ...connection,
          database: scratch,
          connectionLimit: 5,
        }),
      });

      for (const role of ['CEO', 'ADMIN', 'STAFF', 'MERCHANT']) {
        await prisma.role.create({ data: { name: role } });
      }
      await seedPermissions(prisma);
      await seedCeoPermissions(prisma);
      const catalog = await prisma.permission.findMany({
        where: { slug: { startsWith: 'automation.' } },
        include: { roles: { include: { role: true } } },
      });
      expect(catalog).toHaveLength(12);
      for (const item of catalog) {
        expect(item.roles.map((grant) => grant.role.name)).toEqual(['CEO']);
      }
      for (const name of ['ADMIN', 'MERCHANT']) {
        await prisma.role.update({
          where: { name },
          data: {
            permissions: {
              create: catalog.map(({ id }) => ({ permissionId: id })),
            },
          },
        });
      }
      const replyPermission = await prisma.permission.findUniqueOrThrow({
        where: { slug: 'inbox.reply' },
      });
      const viewPermission = await prisma.permission.findUniqueOrThrow({
        where: { slug: 'inbox.view' },
      });
      await prisma.rolePermission.createMany({
        data: (await prisma.role.findMany()).map(({ id }) => ({ roleId: id, permissionId: viewPermission.id })),
        skipDuplicates: true,
      });
      await prisma.role.update({
        where: { name: 'MERCHANT' },
        data: { permissions: { create: { permissionId: replyPermission.id } } },
      });
      for (const [name, role] of Object.entries({
        ceo: 'CEO',
        admin: 'ADMIN',
        staff: 'STAFF',
        a: 'MERCHANT',
        b: 'MERCHANT',
        inactive: 'ADMIN',
      })) {
        const user = await prisma.user.create({
          data: {
            name,
            username: `automation_${randomUUID().replaceAll('-', '')}`,
            email: name + '@example.invalid',
            hashPassword: 'unused',
            status: name === 'inactive' ? 0 : 1,
            role: { connect: { name: role } },
          },
        });
        actors[name] = user.id;
      }
      await prisma.facebookPage.createMany({
        data: [
          {
            id: 'shop-a',
            metaPageId: '111',
            name: 'A',
            merchantId: actors.a,
            isActive: true,
            connectionStatus: 'APPROVED',
          },
          {
            id: 'shop-b',
            metaPageId: '222',
            name: 'B',
            merchantId: actors.b,
            isActive: true,
            connectionStatus: 'APPROVED',
          },
          {
            id: 'company',
            metaPageId: '333',
            name: 'Company',
            isActive: true,
            connectionStatus: 'APPROVED',
          },
          {
            id: 'shop-a-2',
            metaPageId: '112',
            name: 'Second Merchant A Page',
            merchantId: actors.a,
            isActive: true,
            connectionStatus: 'APPROVED',
          },
          {
            id: 'shop-b-2',
            metaPageId: '223',
            name: 'Second Merchant B Page',
            merchantId: actors.b,
            isActive: true,
            connectionStatus: 'APPROVED',
          },
          {
            id: 'company-2',
            metaPageId: '334',
            name: 'Second Company Page',
            isActive: true,
            connectionStatus: 'APPROVED',
          },
          {
            id: 'pending',
            metaPageId: '444',
            name: 'Pending',
            merchantId: actors.a,
            isActive: false,
            connectionStatus: 'PENDING',
          },
        ],
      });
      const key = randomBytes(32).toString('hex');
      jwt = new JwtService({ secret: key });
      const module = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ isGlobal: true }),
          AutomationModule,
          MessagesModule,
        ],
        controllers: [RolesController],
        providers: [JwtStrategy, RolesService],
      })
        .overrideProvider(ConfigService)
        .useValue(
          new ConfigService({
            JWT_ACCESS_SECRET: key,
            MESSENGER_AUTOMATION_ENABLED: 'false',
            AUTOMATION_MEDIA_PUBLIC_ORIGIN: 'https://media.example.com',
            FACEBOOK_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
          }),
        )
        .overrideProvider(PrismaService)
        .useValue(prisma)
        .compile();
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
    }, 90_000);

    afterAll(async () => {
      try {
        await app?.close();
        await prisma?.$disconnect();
      } finally {
        if (created) await admin?.query('DROP DATABASE ' + scratch);
        await admin?.end();
      }
    });

    const http = () => request(app.getHttpServer());
    // The service must use the current database role instead of trusting this stale JWT role.
    const cookie = (name: string) =>
      'access_token=' + jwt.sign({ sub: actors[name], role: 'CEO' });
    const page = (pageId: string) =>
      '/facebook-pages/' + pageId + '/automation';
    const templates = '/automation/templates';

    it('enforces delegated automation actions for a custom role with a stale JWT', async () => {
      const owner = cookie('ceo');
      const { body: role } = await http()
        .post('/roles')
        .set('Cookie', owner)
        .send({ name: 'FLOW_DESIGNER' })
        .expect(201);
      const user = await prisma.user.create({
        data: {
          roleId: role.id,
          name: 'Designer',
          username: 'designer',
          email: 'designer@example.invalid',
          hashPassword: 'unused',
        },
      });
      actors.designer = user.id;
      const access = cookie('designer');
      const catalog = await prisma.permission.findMany({
        where: { slug: { startsWith: 'automation.' } },
      });
      const route = '/roles/' + role.id + '/permissions';
      const assign = (...slugs: string[]) =>
        http()
          .put(route)
          .set('Cookie', owner)
          .send({
            permissionIds: catalog
              .filter((p) => slugs.includes(p.slug))
              .map((p) => p.id),
          })
          .expect(200);
      const flows = page('company-2') + '/flows';
      const list = () => http().get(flows).set('Cookie', access);
      const create = () =>
        http().post(flows).set('Cookie', access).send({ name: 'Delegated' });
      await list().expect(403);
      await http()
        .put(route)
        .set('Cookie', access)
        .send({ permissionIds: [] })
        .expect(403);
      await assign(AutomationPermissions.view);
      await list().expect(200);
      await http()
        .get(page('shop-a') + '/flows')
        .set('Cookie', access)
        .expect(404);
      await create().expect(403);
      await http()
        .patch(page('company-2') + '/settings')
        .set('Cookie', access)
        .send({ enabled: true })
        .expect(403);
      await http()
        .get(templates + '?pageId=company')
        .set('Cookie', access)
        .expect(403);
      await assign(
        AutomationPermissions.create,
        AutomationPermissions.templateView,
      );
      await list().expect(403);
      const { body: flow } = await create().expect(201);
      const item = flows + '/' + flow.id;
      await http()
        .patch(item)
        .set('Cookie', access)
        .send({ name: 'Rename', revision: 1 })
        .expect(403);
      await http()
        .post(item + '/publish')
        .set('Cookie', access)
        .send({ revision: 1 })
        .expect(403);
      await http()
        .patch(item + '/activation')
        .set('Cookie', access)
        .send({ active: true })
        .expect(403);
      await http().delete(item).set('Cookie', access).expect(403);
      await http()
        .get(templates + '?pageId=company')
        .set('Cookie', access)
        .expect(200);
      await http()
        .get(templates + '?pageId=shop-b')
        .set('Cookie', access)
        .expect(404);
      const make = () =>
        http().post(templates).set('Cookie', access).send({
          pageId: 'company',
          sourcePageId: 'company',
          name: 'Designer template',
          graph,
          triggers,
        });
      await make().expect(403);
      await assign(AutomationPermissions.templateCreate);
      const { body: template } = await make().expect(201);
      const path = templates + '/' + template.id;
      const copy = () =>
        http()
          .post(path + '/copy')
          .set('Cookie', access)
          .send({ pageId: 'company-2' });
      await copy().expect(403);
      await http()
        .patch(path + '?pageId=company')
        .set('Cookie', access)
        .send({ revision: 1, name: 'Update' })
        .expect(403);
      await http()
        .delete(path + '?pageId=company')
        .set('Cookie', access)
        .expect(403);
      await assign(AutomationPermissions.templateCopy);
      await copy().expect(201);
      await assign();
      await seedPermissions(prisma);
      await seedCeoPermissions(prisma);
      await copy().expect(403);
      await create().expect(403);
    });

    it('enforces current role, Page ownership and approval for reads and writes', async () => {
      await http()
        .get(page('shop-a') + '/flows')
        .expect(401);
      await http()
        .post(page('shop-a') + '/flows')
        .set('Cookie', cookie('b'))
        .send({ name: 'Denied' })
        .expect(404);
      await http()
        .get(page('shop-a') + '/settings')
        .set('Cookie', cookie('admin'))
        .expect(404);
      await http()
        .get(page('company') + '/settings')
        .set('Cookie', cookie('staff'))
        .expect(403);
      await http()
        .get(page('company') + '/settings')
        .set('Cookie', cookie('inactive'))
        .expect(403);
      await http()
        .get(page('pending') + '/settings')
        .set('Cookie', cookie('a'))
        .expect(404);
      await http()
        .get(page('company') + '/settings')
        .set('Cookie', cookie('admin'))
        .expect(200);
      await http()
        .get(page('shop-a') + '/settings')
        .set('Cookie', cookie('ceo'))
        .expect(200);
      const own = await http()
        .post(page('shop-a') + '/flows')
        .set('Cookie', cookie('a'))
        .send({ name: 'A only' })
        .expect(201);
      const foreignPath = page('shop-b') + '/flows/' + own.body.id;
      await http().get(foreignPath).set('Cookie', cookie('b')).expect(404);
      await http()
        .put(foreignPath + '/draft/triggers')
        .set('Cookie', cookie('b'))
        .send({ revision: 1, triggers: [] })
        .expect(404);
      await http().delete(foreignPath).set('Cookie', cookie('ceo')).expect(404);
    });

    it('keeps automation off by default and validates Page settings and routing defaults', async () => {
      const route = page('shop-b') + '/settings';
      await http()
        .get(route)
        .set('Cookie', cookie('b'))
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            enabled: false,
            pausedAt: null,
            defaultFlowId: null,
          }),
        );
      expect(
        await prisma.automationSettings.count({ where: { pageId: 'shop-b' } }),
      ).toBe(0);
      await http()
        .patch(route)
        .set('Cookie', cookie('b'))
        .send({ enabled: 'true' })
        .expect(400);
      await http().patch(route).set('Cookie', cookie('b')).send({}).expect(400);
      await http()
        .patch(route)
        .set('Cookie', cookie('b'))
        .send({ enabled: true })
        .expect(200)
        .expect(({ body }) => expect(body.enabled).toBe(true));
      await http()
        .patch(route)
        .set('Cookie', cookie('b'))
        .send({ enabled: false })
        .expect(200);
      await http()
        .patch(route)
        .set('Cookie', cookie('b'))
        .send({ enabled: false, paused: true })
        .expect(200)
        .expect(({ body }) => {
          expect(body.enabled).toBe(false);
          expect(body.pausedAt).toEqual(expect.any(String));
          expect(body).not.toHaveProperty('runEpoch');
        });
      const flow = await http()
        .post(page('shop-b') + '/flows')
        .set('Cookie', cookie('b'))
        .send({ name: 'Default draft' });
      expect(flow.status).toBe(201);
      await http()
        .patch(route)
        .set('Cookie', cookie('b'))
        .send({ defaultFlowId: flow.body.id })
        .expect(409);
      await http()
        .patch(route)
        .set('Cookie', cookie('b'))
        .send({ defaultFlowId: 'missing-or-foreign' })
        .expect(404);
      await http()
        .patch(route)
        .set('Cookie', cookie('b'))
        .send({ enabled: false, paused: false })
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({ enabled: false, pausedAt: null }),
        );
    });

    it('routes a Khmer keyword from a persisted active published version in MySQL', async () => {
      const flow = await http()
        .post(page('shop-a') + '/flows')
        .set('Cookie', cookie('a'))
        .send({ name: 'Khmer routing integration' })
        .expect(201);
      await http()
        .put(page('shop-a') + '/flows/' + flow.body.id + '/draft')
        .set('Cookie', cookie('a'))
        .send({
          revision: 1,
          graph: {
            nodes: [{ id: 'entry', type: 'text', data: { text: 'test' } }],
            edges: [],
          },
          triggers: [
            {
              kind: 'KEYWORD',
              keyword: '  តម្លៃ   ទំនិញ ',
              matchMode: 'EXACT',
              entryNodeId: 'entry',
              priority: 7,
            },
          ],
        })
        .expect(200);
      await http()
        .post(page('shop-a') + '/flows/' + flow.body.id + '/publish')
        .set('Cookie', cookie('a'))
        .send({ revision: 2 })
        .expect(201);
      await http()
        .patch(page('shop-a') + '/flows/' + flow.body.id + '/activation')
        .set('Cookie', cookie('a'))
        .send({ active: true })
        .expect(200);
      await prisma.automationSettings.upsert({
        where: { pageId: 'shop-a' },
        create: { pageId: 'shop-a', enabled: true },
        update: { enabled: true },
      });
      const conversation = await prisma.conversation.create({
        data: {
          pageId: 'shop-a',
          customerPsid: 'routing-integration-customer',
        },
      });
      const routing = new AutomationRoutingService(prisma as never);
      await expect(
        routing.route({
          pageId: 'shop-a',
          conversationId: conversation.id,
          message: ' តម្លៃ   ទំនិញ ',
        }),
      ).resolves.toMatchObject({
        kind: 'route',
        source: 'keyword',
        flowId: flow.body.id,
        versionNo: 1,
        entryNodeId: 'entry',
      });
      await http()
        .delete(page('shop-a') + '/flows/' + flow.body.id)
        .set('Cookie', cookie('a'))
        .expect(204);
      await prisma.automationSettings.update({
        where: { pageId: 'shop-a' },
        data: { enabled: false },
      });
    });

    it('persists, deduplicates and executes a condition flow with the test delivery adapter', async () => {
      const flow = await http()
        .post(page('shop-a') + '/flows')
        .set('Cookie', cookie('a'))
        .send({ name: 'Execution engine integration' })
        .expect(201);
      const graph = {
        nodes: [
          { id: 'start', type: 'start', data: {} },
          {
            id: 'branch',
            type: 'condition',
            data: { keyword: 'តម្លៃ', matchMode: 'CONTAINS' },
          },
          {
            id: 'welcome',
            type: 'text',
            data: { text: 'សួស្តី {{customer}}' },
          },
          { id: 'handover', type: 'handover', data: {} },
          { id: 'end', type: 'end', data: {} },
        ],
        edges: [
          { id: 'start-branch', source: 'start', target: 'branch' },
          {
            id: 'branch-yes',
            source: 'branch',
            target: 'welcome',
            sourceHandle: 'true',
          },
          {
            id: 'branch-no',
            source: 'branch',
            target: 'end',
            sourceHandle: 'false',
          },
          { id: 'welcome-handover', source: 'welcome', target: 'handover' },
        ],
      };
      await http()
        .put(page('shop-a') + '/flows/' + flow.body.id + '/draft')
        .set('Cookie', cookie('a'))
        .send({
          revision: 1,
          graph,
          triggers: [
            {
              kind: 'KEYWORD',
              keyword: 'test',
              matchMode: 'CONTAINS',
              entryNodeId: 'start',
            },
          ],
        })
        .expect(200);
      await http()
        .post(page('shop-a') + '/flows/' + flow.body.id + '/publish')
        .set('Cookie', cookie('a'))
        .send({ revision: 2 })
        .expect(201);
      await http()
        .patch(page('shop-a') + '/flows/' + flow.body.id + '/activation')
        .set('Cookie', cookie('a'))
        .send({ active: true })
        .expect(200);
      await prisma.automationSettings.upsert({
        where: { pageId: 'shop-a' },
        create: { pageId: 'shop-a', enabled: true },
        update: { enabled: true },
      });
      const conversation = await prisma.conversation.create({
        data: { pageId: 'shop-a', customerPsid: 'execution-engine-customer' },
      });
      const eventId = 'meta-execution-engine-event';
      const message = await prisma.message.create({
        data: {
          conversationId: conversation.id,
          metaMessageId: eventId,
          senderType: 'CUSTOMER',
          senderId: conversation.customerPsid,
          text: 'test តម្លៃ?',
          sentAt: new Date(),
        },
      });
      const routing = new AutomationRoutingService(prisma as never);
      const allowTestDispatch = {
        resolve: async () => ({
          canSend: true,
          messaging: { messaging_type: 'RESPONSE' },
          reason: null,
        }),
      };
      const delivery = new TestAutomationDeliveryAdapter();
      const outcomes: DeliveryResult[] = [
        { kind: 'not_sent_retryable' as const, code: 'TEST_TEMPORARY_FAILURE' },
        { kind: 'sent' as const, providerMessageId: 'test-confirmed-message' },
      ];
      delivery.deliver = async () => outcomes.shift()!;
      const engine = new AutomationExecutionService(
        prisma as never,
        routing,
        allowTestDispatch as never,
        delivery,
      );
      const input = {
        pageId: 'shop-a',
        conversationId: conversation.id,
        source: 'MESSENGER_MESSAGE' as const,
        eventId,
        inboundMessageId: message.id,
        messageText: message.text ?? '',
        sourceTimestamp: message.sentAt,
      };
      const accepted = await engine.acceptEvent(input);
      expect(accepted).toMatchObject({ duplicate: false, status: 'QUEUED' });
      await expect(engine.acceptEvent(input)).resolves.toMatchObject({
        duplicate: true,
        executionId: accepted.executionId,
      });
      await expect(engine.runNext()).resolves.toMatchObject({
        executionId: accepted.executionId,
        status: 'RETRY_WAIT',
      });
      await prisma.automationExecution.update({
        where: { id: BigInt(accepted.executionId) },
        data: { availableAt: new Date(0) },
      });
      await prisma.automationJob.updateMany({
        where: { executionId: BigInt(accepted.executionId) },
        data: { availableAt: new Date(0) },
      });
      await expect(engine.runNext()).resolves.toMatchObject({
        executionId: accepted.executionId,
        status: 'SUCCEEDED',
      });
      const execution = await prisma.automationExecution.findFirstOrThrow({
        where: { id: BigInt(accepted.executionId) },
        include: { session: true, jobs: true },
      });
      expect(execution.status).toBe('SUCCEEDED');
      expect(execution.session).toMatchObject({
        status: 'HUMAN_HANDOVER',
        currentNodeId: 'handover',
      });
      expect(execution.jobs).toHaveLength(1);
      expect(execution.jobs[0]).toMatchObject({
        status: 'SUCCEEDED',
        dispatchOutcome: 'CONFIRMED_SENT',
      });

      const secondConversation = await prisma.conversation.create({
        data: {
          pageId: 'shop-a',
          customerPsid: 'execution-engine-end-customer',
        },
      });
      const secondMessage = await prisma.message.create({
        data: {
          conversationId: secondConversation.id,
          metaMessageId: 'meta-execution-engine-end-event',
          senderType: 'CUSTOMER',
          senderId: secondConversation.customerPsid,
          text: 'test',
          sentAt: new Date(),
        },
      });
      const secondAccepted = await engine.acceptEvent({
        pageId: 'shop-a',
        conversationId: secondConversation.id,
        source: 'MESSENGER_MESSAGE',
        eventId: secondMessage.metaMessageId,
        inboundMessageId: secondMessage.id,
        sourceTimestamp: secondMessage.sentAt,
      });
      await expect(engine.runNext()).resolves.toMatchObject({
        executionId: secondAccepted.executionId,
        status: 'SUCCEEDED',
      });
      const ended = await prisma.automationExecution.findFirstOrThrow({
        where: { id: BigInt(secondAccepted.executionId) },
        include: { session: true },
      });
      expect(ended.session).toMatchObject({
        status: 'COMPLETED',
        currentNodeId: 'end',
        activeSlot: null,
      });
      const recoveryConversation = await prisma.conversation.create({
        data: {
          pageId: 'shop-a',
          customerPsid: 'execution-engine-recovery-customer',
        },
      });
      const recoveryMessage = await prisma.message.create({
        data: {
          conversationId: recoveryConversation.id,
          metaMessageId: 'meta-execution-engine-recovery-event',
          senderType: 'CUSTOMER',
          senderId: recoveryConversation.customerPsid,
          text: 'test តម្លៃ',
          sentAt: new Date(),
        },
      });
      const recoveryAccepted = await engine.acceptEvent({
        pageId: 'shop-a',
        conversationId: recoveryConversation.id,
        source: 'MESSENGER_MESSAGE',
        eventId: recoveryMessage.metaMessageId,
        inboundMessageId: recoveryMessage.id,
        sourceTimestamp: recoveryMessage.sentAt,
      });
      await prisma.automationExecution.update({
        where: { id: BigInt(recoveryAccepted.executionId) },
        data: {
          status: 'RUNNING',
          leaseToken: 'f07abc14-1722-49c4-a51c-59a834a6e3af',
          leaseExpiresAt: new Date(Date.now() + 30_000),
        },
      });
      expect(
        await engine.recoverExpiredLeases(new Date(Date.now() + 60_000)),
      ).toBe(1);
      await prisma.automationExecution.update({
        where: { id: BigInt(recoveryAccepted.executionId) },
        data: { availableAt: new Date(0) },
      });
      outcomes.push({ kind: 'unknown', code: 'TEST_OUTCOME_UNKNOWN' });
      const concurrentRuns = await Promise.all([
        engine.runNext(),
        engine.runNext(),
      ]);
      expect(
        concurrentRuns.filter(
          (run) => run?.executionId === recoveryAccepted.executionId,
        ),
      ).toHaveLength(1);
      const reviewExecution = await prisma.automationExecution.findFirstOrThrow(
        {
          where: { id: BigInt(recoveryAccepted.executionId) },
          include: { jobs: true },
        },
      );
      expect(reviewExecution.status).toBe('NEEDS_REVIEW');
      expect(reviewExecution.jobs[0]).toMatchObject({
        status: 'NEEDS_REVIEW',
        dispatchOutcome: 'UNKNOWN',
      });
      await http()
        .delete(page('shop-a') + '/flows/' + flow.body.id)
        .set('Cookie', cookie('a'))
        .expect(204);
      await prisma.automationSettings.update({
        where: { pageId: 'shop-a' },
        data: { enabled: false },
      });
    });

    it('executes media, quick replies, user input and postback buttons with persisted waits', async () => {
      const flow = await http()
        .post(page('shop-a') + '/flows')
        .set('Cookie', cookie('a'))
        .send({ name: 'Advanced node MySQL integration' })
        .expect(201);
      const graph = {
        nodes: [
          { id: 'start', type: 'start', data: {} },
          {
            id: 'media',
            type: 'media',
            data: {
              mediaType: 'image',
              url: 'https://cdn.example.com/hello.jpg',
            },
          },
          {
            id: 'replies',
            type: 'quick-replies',
            data: {
              prompt: 'Choose',
              options: [
                { id: 'to-input', label: 'Enter name' },
                { id: 'to-buttons', label: 'Skip name' },
              ],
            },
          },
          {
            id: 'user-input',
            type: 'user-input',
            data: { prompt: 'What is your name?', variable: 'customer_name' },
          },
          {
            id: 'buttons',
            type: 'buttons',
            data: {
              prompt: 'Confirm?',
              options: [{ id: 'confirm', label: 'Confirm' }],
            },
          },
          { id: 'end', type: 'end', data: {} },
        ],
        edges: [
          { id: 'start-media', source: 'start', target: 'media' },
          { id: 'media-replies', source: 'media', target: 'replies' },
          {
            id: 'reply-input',
            source: 'replies',
            target: 'user-input',
            sourceHandle: 'to-input',
          },
          {
            id: 'reply-buttons',
            source: 'replies',
            target: 'buttons',
            sourceHandle: 'to-buttons',
          },
          { id: 'input-buttons', source: 'user-input', target: 'buttons' },
          {
            id: 'buttons-end',
            source: 'buttons',
            target: 'end',
            sourceHandle: 'confirm',
          },
        ],
      };
      await http()
        .put(page('shop-a') + '/flows/' + flow.body.id + '/draft')
        .set('Cookie', cookie('a'))
        .send({
          revision: 1,
          graph,
          triggers: [
            {
              kind: 'KEYWORD',
              keyword: 'task-05g2-start',
              matchMode: 'EXACT',
              entryNodeId: 'start',
            },
          ],
        })
        .expect(200);
      await http()
        .post(page('shop-a') + '/flows/' + flow.body.id + '/publish')
        .set('Cookie', cookie('a'))
        .send({ revision: 2 })
        .expect(201);
      await http()
        .patch(page('shop-a') + '/flows/' + flow.body.id + '/activation')
        .set('Cookie', cookie('a'))
        .send({ active: true })
        .expect(200);
      await prisma.automationSettings.upsert({
        where: { pageId: 'shop-a' },
        create: { pageId: 'shop-a', enabled: true },
        update: { enabled: true },
      });
      const conversation = await prisma.conversation.create({
        data: { pageId: 'shop-a', customerPsid: 'advanced-node-customer' },
      });
      const deliveryPayloads: Record<string, unknown>[] = [];
      const adapter = new TestAutomationDeliveryAdapter();
      adapter.deliver = async ({ payload }) => {
        deliveryPayloads.push(payload as Record<string, unknown>);
        return {
          kind: 'sent',
          providerMessageId: `test:${deliveryPayloads.length}`,
        };
      };
      const routing = new AutomationRoutingService(prisma as never);
      const allowTestDispatch = {
        resolve: async () => ({
          canSend: true,
          messaging: { messaging_type: 'RESPONSE' },
          reason: null,
        }),
      };
      let engine = new AutomationExecutionService(
        prisma as never,
        routing,
        allowTestDispatch as never,
        adapter,
      );
      const saveCustomerMessage = (metaMessageId: string, text: string) =>
        prisma.message.create({
          data: {
            conversationId: conversation.id,
            metaMessageId,
            senderType: 'CUSTOMER',
            senderId: conversation.customerPsid,
            text,
            sentAt: new Date(),
          },
        });
      const firstMessage = await saveCustomerMessage(
        'advanced-node-start-event',
        'task-05g2-start',
      );
      const first = await engine.acceptEvent({
        pageId: 'shop-a',
        conversationId: conversation.id,
        source: 'MESSENGER_MESSAGE',
        eventId: firstMessage.metaMessageId,
        inboundMessageId: firstMessage.id,
        sourceTimestamp: firstMessage.sentAt,
      });
      await expect(engine.runNext()).resolves.toMatchObject({
        executionId: first.executionId,
        status: 'SUCCEEDED',
      });
      expect(deliveryPayloads.map((payload) => payload.type)).toEqual([
        'media',
        'quick-replies',
      ]);
      const session = await prisma.automationSession.findFirstOrThrow({
        where: {
          conversationId: conversation.id,
          pageId: 'shop-a',
          activeSlot: 1,
        },
      });
      const persistedWait = (
        session.variables as {
          __automation: {
            waiting: {
              kind: string;
              options: { id: string; payload: string }[];
            };
          };
        }
      ).__automation.waiting;
      expect(persistedWait.kind).toBe('quick-replies');

      const replyDelivery = deliveryPayloads.find(
        (payload) => payload.type === 'quick-replies',
      )!;
      const replyOptions = replyDelivery.options as {
        id: string;
        payload: string;
      }[];
      const acceptPostback = (eventId: string, payload: string) =>
        engine.acceptEvent({
          pageId: 'shop-a',
          conversationId: conversation.id,
          source: 'MESSENGER_POSTBACK',
          eventId,
          postbackPayload: payload,
          sourceTimestamp: new Date(),
        });
      const selected = await acceptPostback(
        'advanced-node-reply-event',
        replyOptions[0].payload,
      );
      await expect(engine.runNext()).resolves.toMatchObject({
        executionId: selected.executionId,
        status: 'SUCCEEDED',
      });
      expect(deliveryPayloads.at(-1)).toMatchObject({
        type: 'text',
        text: 'What is your name?',
      });
      const userWaitSession = await prisma.automationSession.findFirstOrThrow({
        where: { id: session.id },
      });
      expect(
        (
          userWaitSession.variables as {
            __automation: { waiting: { kind: string; variable: string } };
          }
        ).__automation.waiting,
      ).toMatchObject({ kind: 'user-input', variable: 'customer_name' });

      const inputMessage = await saveCustomerMessage(
        'advanced-node-user-input',
        '  Chan Leng  ',
      );
      const inputExecution = await engine.acceptEvent({
        pageId: 'shop-a',
        conversationId: conversation.id,
        source: 'MESSENGER_MESSAGE',
        eventId: inputMessage.metaMessageId,
        inboundMessageId: inputMessage.id,
        sourceTimestamp: inputMessage.sentAt,
      });
      await expect(engine.runNext()).resolves.toMatchObject({
        executionId: inputExecution.executionId,
        status: 'SUCCEEDED',
      });
      const buttonDelivery = deliveryPayloads.at(-1)!;
      expect(buttonDelivery.type).toBe('buttons');
      const buttonOption = (
        buttonDelivery.options as { id: string; payload: string }[]
      )[0];
      const afterInput = await prisma.automationSession.findFirstOrThrow({
        where: { id: session.id },
      });
      expect(afterInput.variables).toMatchObject({
        customer_name: 'Chan Leng',
      });

      await expect(
        acceptPostback('advanced-node-stale-reply', replyOptions[1].payload),
      ).resolves.toMatchObject({ duplicate: false, status: 'SKIPPED' });
      const unrelatedMessage = await saveCustomerMessage(
        'advanced-node-unrelated-message',
        'not a button',
      );
      const selectionRetry = await engine.acceptEvent({
        pageId: 'shop-a',
        conversationId: conversation.id,
        source: 'MESSENGER_MESSAGE',
        eventId: unrelatedMessage.metaMessageId,
        inboundMessageId: unrelatedMessage.id,
        sourceTimestamp: unrelatedMessage.sentAt,
      });
      expect(selectionRetry).toMatchObject({
        duplicate: false,
        status: 'QUEUED',
      });
      await expect(engine.runNext()).resolves.toMatchObject({
        executionId: selectionRetry.executionId,
        status: 'SUCCEEDED',
      });
      expect(deliveryPayloads.at(-1)).toMatchObject({
        type: 'buttons',
        prompt: 'Confirm?',
      });

      const button = await acceptPostback(
        'advanced-node-button-event',
        buttonOption.payload,
      );
      await expect(
        engine.acceptEvent({
          pageId: 'shop-a',
          conversationId: conversation.id,
          source: 'MESSENGER_POSTBACK',
          eventId: 'advanced-node-button-event',
          postbackPayload: buttonOption.payload,
          sourceTimestamp: new Date(),
        }),
      ).resolves.toMatchObject({
        duplicate: true,
        executionId: button.executionId,
      });
      await expect(engine.runNext()).resolves.toMatchObject({
        executionId: button.executionId,
        status: 'SUCCEEDED',
      });
      const completed = await prisma.automationSession.findFirstOrThrow({
        where: { id: session.id },
      });
      expect(completed).toMatchObject({
        status: 'COMPLETED',
        currentNodeId: 'end',
        activeSlot: null,
      });

      // A newly constructed worker must resume from the persisted wait after restart.
      const retryStartMessage = await saveCustomerMessage(
        'advanced-node-retry-start',
        'task-05g2-start',
      );
      const retryStart = await engine.acceptEvent({
        pageId: 'shop-a',
        conversationId: conversation.id,
        source: 'MESSENGER_MESSAGE',
        eventId: retryStartMessage.metaMessageId,
        inboundMessageId: retryStartMessage.id,
        sourceTimestamp: retryStartMessage.sentAt,
      });
      await expect(engine.runNext()).resolves.toMatchObject({
        executionId: retryStart.executionId,
        status: 'SUCCEEDED',
      });
      engine = new AutomationExecutionService(
        prisma as never,
        routing,
        allowTestDispatch as never,
        adapter,
      );
      const retryQuickReplies = deliveryPayloads
        .filter((payload) => payload.type === 'quick-replies')
        .at(-1)!;
      const retryOption = (
        retryQuickReplies.options as { id: string; payload: string }[]
      )[0];
      const retryChoice = await acceptPostback(
        'advanced-node-retry-choice',
        retryOption.payload,
      );
      await expect(engine.runNext()).resolves.toMatchObject({
        executionId: retryChoice.executionId,
        status: 'SUCCEEDED',
      });
      for (let attempt = 1; attempt <= 3; attempt++) {
        const invalidMessage = await saveCustomerMessage(
          `advanced-node-invalid-input-${attempt}`,
          '   ',
        );
        const invalidInput = await engine.acceptEvent({
          pageId: 'shop-a',
          conversationId: conversation.id,
          source: 'MESSENGER_MESSAGE',
          eventId: invalidMessage.metaMessageId,
          inboundMessageId: invalidMessage.id,
          sourceTimestamp: invalidMessage.sentAt,
        });
        await expect(engine.runNext()).resolves.toMatchObject({
          executionId: invalidInput.executionId,
          status: attempt < 3 ? 'SUCCEEDED' : 'SKIPPED',
        });
      }
      const handedOver = await prisma.automationSession.findFirstOrThrow({
        where: {
          conversationId: conversation.id,
          pageId: 'shop-a',
          status: 'HUMAN_HANDOVER',
        },
      });
      expect(handedOver.status).toBe('HUMAN_HANDOVER');
      expect(
        (handedOver.variables as { __automation?: { waiting?: unknown } })
          .__automation?.waiting,
      ).toBeUndefined();

      const liveConversation = await prisma.conversation.create({
        data: { pageId: 'shop-a', customerPsid: 'advanced-live-fixture' },
      });
      await prisma.facebookPage.update({
        where: { id: 'shop-a' },
        data: { name: 'Benjamin' },
      });
      await prisma.facebookPage.update({
        where: { id: 'shop-a' },
        data: { pageAccessTokenEncrypted: 'test-only-encrypted-placeholder' },
      });
      const scopeConfig = new ConfigService({
        NODE_ENV: 'test',
        MESSENGER_AUTOMATION_ENABLED: 'true',
        MESSENGER_AUTOMATION_TEST_MODE: 'true',
        MESSENGER_AUTOMATION_TEST_PAGE_ID: '111',
        MESSENGER_AUTOMATION_TEST_CONVERSATION_IDS: liveConversation.id,
      });
      const scope = new MessengerAutomationScope(scopeConfig, prisma as never);
      const apiConfig = app.get(ConfigService);
      apiConfig.set('NODE_ENV', 'test');
      apiConfig.set('MESSENGER_AUTOMATION_ENABLED', 'true');
      apiConfig.set('MESSENGER_AUTOMATION_TEST_MODE', 'true');
      apiConfig.set('MESSENGER_AUTOMATION_TEST_PAGE_ID', '111');
      apiConfig.set(
        'MESSENGER_AUTOMATION_TEST_CONVERSATION_IDS',
        liveConversation.id,
      );
      try {
        await http()
          .patch(page('shop-a') + '/settings')
          .set('Cookie', cookie('b'))
          .send({ enabled: true })
          .expect(404);
        await http()
          .patch(page('shop-a') + '/settings')
          .set('Cookie', cookie('a'))
          .send({ enabled: true })
          .expect(200);
      } finally {
        apiConfig.set('MESSENGER_AUTOMATION_ENABLED', 'false');
        apiConfig.set('MESSENGER_AUTOMATION_TEST_MODE', 'false');
      }
      const emitted: string[] = [];
      const chat = {
        emitNewMessage: async ({ messageId }: { messageId: string }) => {
          emitted.push(messageId);
        },
        emitConversationUpdated: async () => {},
      };
      let providerSendCount = 0;
      let onQuickReplySent: ((payload: string) => Promise<void>) | undefined;
      const facebook = {
        ownsMessengerThread: async () => true,
        sendAutomationMessage: async ({
          dispatch,
          message,
        }: {
          message: { quick_replies?: { payload: string }[] };
          dispatch: (
            start: () => Promise<Response>,
          ) => Promise<Response | null>;
        }) => {
          const allowed = await dispatch(
            async () => new Response(null, { status: 200 }),
          );
          if (allowed && message.quick_replies?.[0]) {
            await onQuickReplySent?.(message.quick_replies[0].payload);
          }
          return allowed
            ? {
                kind: 'sent',
                messageId: `advanced-live-send-${++providerSendCount}`,
              }
            : { kind: 'blocked' };
        },
      };
      const liveAdapter = new MessengerAutomationDelivery(
        prisma as never,
        scope,
        facebook as never,
        chat as never,
      );
      const liveEngine = new AutomationExecutionService(
        prisma as never,
        routing,
        allowTestDispatch as never,
        liveAdapter,
      );
      const inbox = new MessagesService(
        prisma as never,
        chat as never,
        { getUserProfile: async () => null } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        liveEngine,
        scope,
      );
      const inbound = {
        channel: 'messaging' as const,
        metaPageId: '111',
        customerPsid: liveConversation.customerPsid,
        metaMessageId: 'advanced-live-inbound',
        text: 'task-05g2-start',
        sentAt: new Date(),
      };
      await expect(inbox.saveIncomingMessage(inbound)).resolves.toMatchObject({
        status: 'SAVED',
      });
      await expect(inbox.saveIncomingMessage(inbound)).resolves.toMatchObject({
        status: 'DUPLICATE',
      });
      const receipt = await prisma.automationExecution.findFirstOrThrow({
        where: {
          conversationId: liveConversation.id,
          source: 'MESSENGER_MESSAGE',
        },
      });
      expect(receipt.inboundMessageId).toBeTruthy();
      const workerScope = (await scope.resolve())[0];
      expect(workerScope).toMatchObject({
        pageId: 'shop-a',
        metaPageId: '111',
      });
      onQuickReplySent = async (payload) => {
        await expect(
          inbox.saveIncomingMessage({
            ...inbound,
            sentAt: new Date(),
            metaMessageId: 'advanced-live-quick',
            text: 'Give name',
            quickReplyPayload: payload,
          }),
        ).resolves.toMatchObject({ status: 'SAVED' });
      };
      await expect(liveEngine.runNext(workerScope)).resolves.toMatchObject({
        status: 'SUCCEEDED',
      });
      const outbound = await prisma.message.findMany({
        where: { conversationId: liveConversation.id, senderType: 'AGENT' },
      });
      expect(outbound).toHaveLength(2);
      expect(emitted).toEqual(
        expect.arrayContaining(outbound.map((message) => message.id)),
      );
      const liveSession = await prisma.automationSession.findFirstOrThrow({
        where: { conversationId: liveConversation.id, activeSlot: 1 },
      });
      const quickAction = (
        liveSession.variables as {
          __automation: { waiting: { options: { payload: string }[] } };
        }
      ).__automation.waiting.options[0].payload;
      const quickReceipt = await prisma.automationExecution.findFirstOrThrow({
        where: {
          conversationId: liveConversation.id,
          source: 'MESSENGER_POSTBACK',
        },
      });
      expect(quickReceipt).toMatchObject({
        actionPayload: quickAction,
        status: 'QUEUED',
      });
      expect(quickReceipt.inboundMessageId).toBeTruthy();
      const postbackFixture = {
        metaPageId: '111',
        customerPsid: liveConversation.customerPsid,
        payload: 'stale-button',
        sentAt: new Date(),
      };
      await inbox.acceptMessengerPostback(postbackFixture);
      await inbox.acceptMessengerPostback(postbackFixture);
      expect(
        await prisma.automationExecution.count({
          where: {
            conversationId: liveConversation.id,
            source: 'MESSENGER_POSTBACK',
            actionPayload: 'stale-button',
          },
        }),
      ).toBe(1);
      await liveEngine.setHumanHandover('shop-a', liveConversation.id, true);
      await expect(liveEngine.runNext(workerScope)).resolves.toMatchObject({
        status: 'SKIPPED',
      });
      expect(providerSendCount).toBe(2);
      await prisma.facebookPage.update({
        where: { id: 'shop-a' },
        data: { name: 'A' },
      });

      await http()
        .delete(page('shop-a') + '/flows/' + flow.body.id)
        .set('Cookie', cookie('a'))
        .expect(204);
      await prisma.automationSettings.update({
        where: { pageId: 'shop-a' },
        data: { enabled: false },
      });
    });

    it('routes both flows, then starts a fresh flow after a manual reply and authorized resume', async () => {
      const pageId = 'shop-b';
      const route = page(pageId);
      const auth = cookie('b');
      const flows = [];
      for (const [name, keyword, matchMode] of [
        ['Welcome fixture', 'hello', 'EXACT'],
        ['Customer service fixture', 'support', 'CONTAINS'],
      ]) {
        const { body } = await http()
          .post(route + '/flows')
          .set('Cookie', auth)
          .send({ name })
          .expect(201);
        const flowRoute = route + '/flows/' + body.id;
        await http()
          .put(flowRoute + '/draft')
          .set('Cookie', auth)
          .send({
            revision: 1,
            graph,
            triggers: [
              { kind: 'KEYWORD', keyword, matchMode, entryNodeId: 'welcome' },
            ],
          })
          .expect(200);
        await http()
          .post(flowRoute + '/publish')
          .set('Cookie', auth)
          .send({ revision: 2 })
          .expect(201);
        await http()
          .patch(flowRoute + '/activation')
          .set('Cookie', auth)
          .send({ active: true })
          .expect(200);
        flows.push(body.id);
      }
      await http()
        .patch(route + '/settings')
        .set('Cookie', auth)
        .send({ enabled: true, paused: false })
        .expect(200);
      await prisma.facebookPage.update({
        where: { id: pageId },
        data: { pageAccessTokenEncrypted: 'integration-placeholder' },
      });
      const config = new ConfigService({
        MESSENGER_AUTOMATION_ENABLED: 'false',
      });
      const scope = new MessengerAutomationScope(config, prisma as never);
      const engine = new AutomationExecutionService(
        prisma as never,
        new AutomationRoutingService(prisma as never),
        {
          resolve: async () => ({
            canSend: true,
            messaging: { messaging_type: 'RESPONSE' },
          }),
        } as never,
        new TestAutomationDeliveryAdapter(),
      );
      const emitConversationUpdated = vi.fn();
      const inbox = new MessagesService(
        prisma as never,
        { emitNewMessage: async () => {}, emitConversationUpdated } as never,
        { getUserProfile: async () => null } as never,
        {
          sendMessage: async () => ({ message_id: 'manual-handover-test' }),
        } as never,
        {} as never,
        {} as never,
        {
          requireManualReply: async () => ({
            messaging: { messaging_type: 'RESPONSE' },
          }),
        } as never,
        engine,
        scope,
      );
      const incoming = (id: string, text: string) =>
        inbox.saveIncomingMessage({
          channel: 'messaging',
          metaPageId: '222',
          customerPsid: 'two-flow-test',
          metaMessageId: id,
          text,
          sentAt: new Date(),
        });
      await expect(incoming('switch-off', 'hello')).resolves.toMatchObject({
        status: 'SAVED',
      });
      await expect(scope.resolve()).resolves.toEqual([]);
      expect(
        await prisma.automationExecution.count({ where: { pageId } }),
      ).toBe(0);
      config.set('MESSENGER_AUTOMATION_ENABLED', 'true');
      const workerScope = (await scope.resolve()).find(
        (entry) => entry.pageId === pageId,
      );
      if (!workerScope) throw new Error('Missing enabled Page scope');
      for (const [index, keyword] of ['hello', 'need support'].entries()) {
        await expect(
          incoming('two-flow-' + index, keyword),
        ).resolves.toMatchObject({ status: 'SAVED' });
        const row = await prisma.automationExecution.findFirstOrThrow({
          where: { pageId, status: 'QUEUED' },
          select: { id: true, flowId: true, conversationId: true },
        });
        expect(row.flowId).toBe(flows[index]);
        await expect(engine.runNext(workerScope)).resolves.toMatchObject({
          executionId: String(row.id),
          status: 'SUCCEEDED',
        });
        expect(
          await prisma.automationJob.count({
            where: { executionId: row.id, status: 'SUCCEEDED' },
          }),
        ).toBe(1);
      }
      const conversation = await prisma.conversation.findFirstOrThrow({
        where: { pageId, customerPsid: 'two-flow-test' },
      });
      const held = await prisma.automationSession.create({
        data: {
          pageId,
          conversationId: conversation.id,
          flowId: flows[1],
          versionNo: 1,
          status: 'RUNNING',
          activeSlot: 1,
          currentNodeId: 'welcome',
          variables: {},
        },
      });
      const control = '/conversations/' + conversation.id + '/automation';
      await http().get(control).expect(401);
      await http()
        .post(control + '/pause')
        .set('Cookie', cookie('a'))
        .expect(404);
      await http()
        .post(control + '/resume')
        .set('Cookie', cookie('staff'))
        .expect(404);
      const ceoRole = await prisma.role.findUniqueOrThrow({ where: { name: 'CEO' } });
      const replyGrant = await prisma.permission.findUniqueOrThrow({ where: { slug: 'inbox.reply' } });
      const grant = { roleId: ceoRole.id, permissionId: replyGrant.id };
      await prisma.rolePermission.delete({ where: { roleId_permissionId: grant } });
      try {
        await http()
          .post(control + '/pause')
          .set('Cookie', cookie('ceo'))
          .expect(403);
      } finally {
        await prisma.rolePermission.create({ data: grant });
      }
      await incoming('delivery-pending-before-handover', 'hello');
      const prior = await prisma.automationExecution.findFirstOrThrow({
        where: { pageId, sessionId: held.id, status: 'QUEUED' },
        select: { id: true },
      });
      await inbox.sendMessage(
        conversation.id,
        { text: 'Manual test reply' },
        actors.b,
      );
      expect(emitConversationUpdated).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'AUTOMATION_STATUS',
          conversationId: conversation.id,
          automation: { paused: true, pausedAt: expect.any(String) },
        }),
      );
      const { body: paused } = await http()
        .get(control)
        .set('Cookie', auth)
        .expect(200);
      expect(paused).toMatchObject({
        pageId,
        paused: true,
        pausedAt: expect.any(String),
      });
      await http()
        .post(control + '/pause')
        .set('Cookie', auth)
        .expect(200)
        .expect(paused);
      await expect(incoming('handover-held', 'hello')).resolves.toMatchObject({
        status: 'SAVED',
      });
      expect(
        await prisma.automationExecution.count({ where: { pageId } }),
      ).toBe(3);
      await prisma.automationExecution.update({
        where: { id: prior.id },
        data: { status: 'NEEDS_REVIEW' },
      });
      await http()
        .post(control + '/resume')
        .set('Cookie', auth)
        .expect(409)
        .expect(({ body }) =>
          expect(body.code).toBe('AUTOMATION_DELIVERY_UNRESOLVED'),
        );
      await prisma.automationExecution.update({
        where: { id: prior.id },
        data: { status: 'FAILED', finishedAt: new Date() },
      });
      const resumed = {
        pageId,
        conversationId: conversation.id,
        paused: false,
        pausedAt: null,
      };
      await http()
        .post(control + '/resume')
        .set('Cookie', auth)
        .expect(200)
        .expect(resumed);
      await http()
        .post(control + '/resume')
        .set('Cookie', auth)
        .expect(200)
        .expect(resumed);
      expect(
        await prisma.automationSession.findUnique({ where: { id: held.id } }),
      ).toMatchObject({
        status: 'CANCELLED',
        activeSlot: null,
        endedAt: expect.any(Date),
      });
      await incoming('after-resume', 'hello');
      await expect(incoming('after-resume', 'hello')).resolves.toMatchObject({
        status: 'DUPLICATE',
      });
      const fresh = await prisma.automationExecution.findFirstOrThrow({
        where: { pageId, status: 'QUEUED' },
        select: { id: true, flowId: true, sessionId: true },
      });
      expect(fresh.flowId).toBe(flows[0]);
      expect(fresh.sessionId).not.toBe(held.id);
      await expect(engine.runNext(workerScope)).resolves.toMatchObject({
        executionId: String(fresh.id),
        status: 'SUCCEEDED',
      });
      for (const id of flows)
        await http()
          .delete(route + '/flows/' + id)
          .set('Cookie', auth)
          .expect(204);
      await http()
        .patch(route + '/settings')
        .set('Cookie', auth)
        .send({ enabled: false })
        .expect(200);
    });

    it('interrupts selections with keywords and fallback, preserves user input, and expires idle sessions', async () => {
      const pageId = 'shop-b';
      const route = page(pageId);
      const auth = cookie('b');
      const publish = async (
        name: string,
        nodes: unknown[],
        edges: unknown[],
        isDefault = false,
      ) => {
        const { body } = await http()
          .post(route + '/flows')
          .set('Cookie', auth)
          .send({ name })
          .expect(201);
        const flow = route + '/flows/' + body.id;
        await http()
          .put(flow + '/draft')
          .set('Cookie', auth)
          .send({
            revision: 1,
            graph: { nodes, edges },
            triggers: isDefault
              ? [{ kind: 'DEFAULT_REPLY', entryNodeId: 'entry' }]
              : [
                  {
                    kind: 'KEYWORD',
                    keyword: name,
                    matchMode: 'EXACT',
                    entryNodeId: 'entry',
                  },
                ],
          })
          .expect(200);
        await http()
          .post(flow + '/publish')
          .set('Cookie', auth)
          .send({ revision: 2 })
          .expect(201);
        await http()
          .patch(flow + '/activation')
          .set('Cookie', auth)
          .send({ active: true })
          .expect(200);
        return body.id as string;
      };
      const end = { id: 'end', type: 'end' };
      const choiceFlow = await publish(
        'choose',
        [
          {
            id: 'entry',
            type: 'buttons',
            data: { prompt: 'Choose', options: [{ id: 'yes', label: 'Yes' }] },
          },
          end,
        ],
        [
          {
            id: 'choice-end',
            source: 'entry',
            target: 'end',
            sourceHandle: 'yes',
          },
        ],
      );
      const inputFlow = await publish(
        'collect',
        [
          {
            id: 'entry',
            type: 'user-input',
            data: { prompt: 'Your name?', variable: 'name' },
          },
          end,
        ],
        [{ id: 'input-end', source: 'entry', target: 'end' }],
      );
      await http()
        .patch(route + '/settings')
        .set('Cookie', auth)
        .send({ enabled: true, paused: false })
        .expect(200);
      const conversation = await prisma.conversation.create({
        data: { pageId, customerPsid: 'interruption-fixture' },
      });
      const sent: unknown[] = [];
      const adapter = new TestAutomationDeliveryAdapter();
      adapter.deliver = async (job) => {
        sent.push(job.payload);
        return {
          kind: 'sent',
          providerMessageId: 'interruption-' + sent.length,
        };
      };
      const engine = new AutomationExecutionService(
        prisma as never,
        new AutomationRoutingService(prisma as never),
        {
          resolve: async () => ({
            canSend: true,
            messaging: { messaging_type: 'RESPONSE' },
          }),
        } as never,
        adapter,
      );
      const scope = { pageId };
      let eventNo = 0;
      const receipt = async (value: string, payload?: string) => {
        const eventId = 'interrupt-event-' + ++eventNo;
        const message = await prisma.message.create({
          data: {
            conversationId: conversation.id,
            metaMessageId: eventId,
            senderType: 'CUSTOMER',
            senderId: conversation.customerPsid,
            text: value,
            sentAt: new Date(),
          },
        });
        const event = {
          pageId,
          conversationId: conversation.id,
          eventId,
          inboundMessageId: message.id,
          source: payload
            ? ('MESSENGER_POSTBACK' as const)
            : ('MESSENGER_MESSAGE' as const),
          sourceTimestamp: message.sentAt,
          postbackPayload: payload,
        };
        return { event, result: await engine.acceptEvent(event) };
      };
      const run = async (
        value: string,
        payload?: string,
        status = 'SUCCEEDED',
      ) => {
        const { result } = await receipt(value, payload);
        expect(result).toMatchObject({ status: 'QUEUED' });
        await expect(engine.runNext(scope)).resolves.toMatchObject({
          executionId: result.executionId,
          status,
        });
      };
      const active = () =>
        prisma.automationSession.findFirstOrThrow({
          where: { pageId, conversationId: conversation.id, activeSlot: 1 },
        });
      const option = () =>
        (sent.at(-1) as { options: { payload: string }[] }).options[0].payload;
      const reopenedAt = Date.now();
      await run('choose');
      const original = await active();
      expect(original.expiresAt!.getTime()).toBeGreaterThanOrEqual(
        reopenedAt + 15 * 60_000,
      );
      expect(original.expiresAt!.getTime()).toBeLessThanOrEqual(
        Date.now() + 15 * 60_000,
      );
      const outdated = option();
      await run('RESTART');
      expect((await active()).id).not.toBe(original.id);
      expect(
        (
          await prisma.automationSession.findUniqueOrThrow({
            where: { id: original.id },
          })
        ).status,
      ).toBe('CANCELLED');
      expect((await receipt('choose', outdated)).result).toMatchObject({
        status: 'SKIPPED',
        outcomeCode: 'INVALID_INTERACTION',
      });
      const restarted = await active();
      await run('choose');
      expect(await active()).toMatchObject({ flowId: choiceFlow });
      expect((await active()).id).not.toBe(restarted.id);

      await run('collect');
      const input = await active();
      expect(input.flowId).toBe(inputFlow);
      await prisma.automationSession.update({
        where: { id: input.id },
        data: { expiresAt: new Date(Date.now() + 60_000) },
      });
      await run('choose');
      const collected = await prisma.automationSession.findUniqueOrThrow({
        where: { id: input.id },
      });
      expect(collected).toMatchObject({
        status: 'COMPLETED',
        variables: { name: 'choose' },
      });
      expect(collected.expiresAt!.getTime()).toBeGreaterThan(
        Date.now() + 14 * 60_000,
      );

      await run('choose');
      await run('cancel', option()); // The valid button payload wins over the text.
      await run('choose');
      const cancelled = await active();
      const cancel = await receipt('  cancel  ');
      expect(cancel.result).toMatchObject({
        status: 'SKIPPED',
        outcomeCode: 'SESSION_CANCELLED',
      });
      await expect(engine.acceptEvent(cancel.event)).resolves.toMatchObject({
        duplicate: true,
      });
      expect(
        await prisma.automationSession.findUnique({
          where: { id: cancelled.id },
        }),
      ).toMatchObject({ status: 'CANCELLED', activeSlot: null });

      await run('choose');
      const expiring = await active();
      const expiringPayload = option();
      const expiry = expiring.expiresAt!;
      await engine.expireIdleSessions(scope, new Date(expiry.getTime() - 1));
      expect((await active()).id).toBe(expiring.id);
      await engine.expireIdleSessions(scope, expiry);
      expect(
        await prisma.automationSession.findUnique({
          where: { id: expiring.id },
        }),
      ).toMatchObject({ status: 'EXPIRED', activeSlot: null });
      expect((await receipt('choose', expiringPayload)).result).toMatchObject({
        status: 'SKIPPED',
        outcomeCode: 'STALE_INTERACTION',
      });
      await run('choose');
      const manuallyPaused = await active();
      await engine.setHumanHandover(pageId, conversation.id, true);
      await engine.expireIdleSessions(
        scope,
        new Date(Date.now() + 24 * 60 * 60_000),
      );
      expect(await active()).toMatchObject({
        id: manuallyPaused.id,
        status: 'HUMAN_HANDOVER',
      });
      await expect(
        engine.conversationAutomationStatus(pageId, conversation.id),
      ).resolves.toMatchObject({ paused: true, pausedAt: expect.any(Date) });
      await engine.setHumanHandover(pageId, conversation.id, false);
      await run('choose');
      const waiting = await active();
      const invalid = await receipt('something else');
      expect(invalid.result).toMatchObject({ status: 'QUEUED' });
      await engine.expireIdleSessions(
        scope,
        new Date(Date.now() + 24 * 60 * 60_000),
      );
      expect((await active()).id).toBe(waiting.id);
      expect((await receipt('restart')).result).toMatchObject({
        outcomeCode: 'SESSION_DELIVERY_PENDING',
      });
      await expect(engine.acceptEvent(invalid.event)).resolves.toMatchObject({
        duplicate: true,
      });
      await expect(engine.runNext(scope)).resolves.toMatchObject({
        status: 'SUCCEEDED',
      });
      expect(sent.at(-1)).toMatchObject({ type: 'buttons', prompt: 'Choose' });
      await run('cancel please');
      expect((await active()).expiresAt).toEqual(waiting.expiresAt);
      await run('other', undefined, 'SKIPPED');
      await engine.expireIdleSessions(
        scope,
        new Date(Date.now() + 24 * 60 * 60_000),
      );
      expect(await active()).toMatchObject({ status: 'HUMAN_HANDOVER' });
      expect((await receipt('choose')).result).toMatchObject({
        status: 'SKIPPED',
        outcomeCode: 'HUMAN_HANDOVER',
      });

      const defaultFlow = await publish(
        'Default choices',
        [
          {
            id: 'entry',
            type: 'quick-replies',
            data: {
              prompt: 'Default menu',
              options: [{ id: 'yes', label: 'Finish' }],
            },
          },
          end,
        ],
        [
          {
            id: 'default-end',
            source: 'entry',
            target: 'end',
            sourceHandle: 'yes',
          },
        ],
        true,
      );
      await http()
        .patch(route + '/settings')
        .set('Cookie', auth)
        .send({ defaultFlowId: defaultFlow })
        .expect(200);
      await engine.setHumanHandover(pageId, conversation.id, false);
      await run('choose');
      await run('collect'); // A matched keyword wins even with a default configured.
      const inputWithDefault = await active();
      expect(inputWithDefault.flowId).toBe(inputFlow);
      await run('unmatched user input');
      expect(
        await prisma.automationSession.findUnique({
          where: { id: inputWithDefault.id },
        }),
      ).toMatchObject({
        status: 'COMPLETED',
        variables: { name: 'unmatched user input' },
      });

      await run('choose');
      const validButton = await active();
      await run('collect', option());
      expect(
        await prisma.automationSession.findUnique({
          where: { id: validButton.id },
        }),
      ).toMatchObject({ status: 'COMPLETED' });
      await run('choose');
      const choiceBeforeFallback = await active();
      const oldButton = option();
      const beforeFallback = sent.length;
      const fallback = await receipt('unmatched during selection');
      expect(fallback.result).toMatchObject({ status: 'QUEUED' });
      await expect(engine.acceptEvent(fallback.event)).resolves.toMatchObject({
        duplicate: true,
      });
      await expect(engine.runNext(scope)).resolves.toMatchObject({
        executionId: fallback.result.executionId,
        status: 'SUCCEEDED',
      });
      expect(sent).toHaveLength(beforeFallback + 1);
      expect(sent.at(-1)).toMatchObject({
        type: 'quick-replies',
        prompt: 'Default menu',
      });
      expect(
        await prisma.automationSession.findUnique({
          where: { id: choiceBeforeFallback.id },
        }),
      ).toMatchObject({ status: 'CANCELLED', activeSlot: null });
      const defaultSession = await active();
      expect(defaultSession).toMatchObject({
        flowId: defaultFlow,
        currentNodeId: 'entry',
      });
      expect((await receipt('collect', oldButton)).result).toMatchObject({
        status: 'SKIPPED',
        outcomeCode: 'INVALID_INTERACTION',
      });
      await expect(engine.runNext(scope)).resolves.toBeNull();
      await run('unmatched within default');
      expect((await active()).id).toBe(defaultSession.id);
      expect(sent.at(-1)).toMatchObject({
        type: 'quick-replies',
        prompt: 'Default menu',
      });
      await run('choose', option()); // A valid Quick Reply wins over its accompanying text.
      expect(
        await prisma.automationSession.findUnique({
          where: { id: defaultSession.id },
        }),
      ).toMatchObject({ status: 'COMPLETED' });

      await run('choose');
      await run('fallback from a new selection');
      const repeated = await active();
      const beforeRetries = sent.length;
      await run('unmatched attempt one');
      await run('unmatched attempt two');
      await run('unmatched attempt three', undefined, 'SKIPPED');
      expect(sent).toHaveLength(beforeRetries + 2);
      expect(await active()).toMatchObject({
        id: repeated.id,
        status: 'HUMAN_HANDOVER',
      });
      expect((await receipt('unmatched after handover')).result).toMatchObject({
        status: 'SKIPPED',
        outcomeCode: 'HUMAN_HANDOVER',
      });

      for (const id of [choiceFlow, inputFlow, defaultFlow])
        await http()
          .delete(route + '/flows/' + id)
          .set('Cookie', auth)
          .expect(204);
      await http()
        .patch(route + '/settings')
        .set('Cookie', auth)
        .send({ enabled: false })
        .expect(200);
    });

    it('lists and restores archived flows without reopening their old delivery work', async () => {
      const pageId = 'archive-company';
      await prisma.facebookPage.create({
        data: {
          id: pageId,
          metaPageId: 'archive-fixture',
          name: 'Archive fixture',
          isActive: true,
          connectionStatus: 'APPROVED',
        },
      });
      const access = cookie('admin');
      const base = page(pageId);
      const flows = base + '/flows';
      const { body: draft } = await http()
        .post(flows)
        .set('Cookie', access)
        .send({ name: 'Recovery flow' })
        .expect(201);
      const route = flows + '/' + draft.id;
      await http()
        .put(route + '/draft')
        .set('Cookie', access)
        .send({ revision: 1, graph, triggers })
        .expect(200);
      await http()
        .post(route + '/publish')
        .set('Cookie', access)
        .send({ revision: 2 })
        .expect(201);
      await http()
        .patch(route + '/activation')
        .set('Cookie', access)
        .send({ active: true })
        .expect(200);
      await http()
        .patch(base + '/settings')
        .set('Cookie', access)
        .send({ enabled: true, defaultFlowId: draft.id })
        .expect(200);
      const settings = await prisma.automationSettings.findUniqueOrThrow({
        where: { pageId },
      });
      const conversation = await prisma.conversation.create({
        data: { pageId, customerPsid: 'archive-fixture-customer' },
      });
      const session = await prisma.automationSession.create({
        data: {
          pageId,
          conversationId: conversation.id,
          flowId: draft.id,
          versionNo: 1,
          status: 'RUNNING',
          activeSlot: 1,
          currentNodeId: 'welcome',
          variables: { history: true },
        },
      });
      const execution = await prisma.automationExecution.create({
        data: {
          pageId,
          conversationId: conversation.id,
          sessionId: session.id,
          flowId: draft.id,
          versionNo: 1,
          eventKey: '0'.repeat(64),
          source: 'MESSENGER_POSTBACK',
          actionPayload: 'archive-fixture',
          sourceTimestamp: new Date(),
          pageEpoch: settings.runEpoch,
          conversationEpoch: conversation.automationEpoch,
        },
      });
      const job = await prisma.automationJob.create({
        data: {
          pageId,
          executionId: execution.id,
          stepKey: 'welcome',
          kind: 'SEND_MESSENGER_REPLY',
          payload: { text: 'Old reply' },
        },
      });
      const versionWhere = { pageId, flowId: draft.id };
      const versions = await prisma.automationFlowVersion.findMany({
        where: versionWhere,
        include: { triggers: true },
      });
      await http().delete(route).set('Cookie', access).expect(204);
      const archived = flows + '/archived?search=Recovery&limit=1';
      await http()
        .get(archived)
        .set('Cookie', access)
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            total: 1,
            page: 1,
            limit: 1,
            data: [{ id: draft.id, archivedAt: expect.any(String) }],
          }),
        );
      await http()
        .get(archived + '&page=2')
        .set('Cookie', access)
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({ data: [], total: 1 }),
        );
      await http()
        .get(flows)
        .set('Cookie', access)
        .expect(200)
        .expect(({ body }) => expect(body.data).toEqual([]));
      await http().get(archived).set('Cookie', cookie('a')).expect(404);
      await http()
        .patch(route + '/restore')
        .set('Cookie', cookie('a'))
        .expect(404);
      await http()
        .patch(page('company-2') + '/flows/' + draft.id + '/restore')
        .set('Cookie', access)
        .expect(404);
      await http()
        .patch(route + '/restore')
        .set('Cookie', cookie('staff'))
        .expect(403);
      const restore = () =>
        http()
          .patch(route + '/restore')
          .set('Cookie', access)
          .expect(200);
      const [first, second] = await Promise.all([restore(), restore()]);
      expect(first.body).toEqual(second.body);
      expect(first.body).toMatchObject({
        id: draft.id,
        isActive: false,
        archivedAt: null,
        publishedVersionNo: 1,
      });
      const { body: restored } = await http()
        .get(route)
        .set('Cookie', access)
        .expect(200);
      expect(restored).toMatchObject({
        draftGraph: graph,
        publishedVersionNo: 1,
      });
      expect(
        await prisma.automationFlowVersion.findMany({
          where: versionWhere,
          include: { triggers: true },
        }),
      ).toEqual(versions);
      expect(
        await prisma.automationSettings.findUnique({ where: { pageId } }),
      ).toMatchObject({ enabled: true, defaultFlowId: null });
      expect(
        await prisma.automationSession.findUnique({
          where: { id: session.id },
        }),
      ).toMatchObject({
        status: 'CANCELLED',
        activeSlot: null,
        variables: { history: true },
      });
      expect(
        await prisma.automationExecution.findUnique({
          where: { id: execution.id },
        }),
      ).toMatchObject({ status: 'SKIPPED', outcomeCode: 'FLOW_ARCHIVED' });
      expect(
        await prisma.automationJob.findUnique({ where: { id: job.id } }),
      ).toMatchObject({ status: 'CANCELLED', payload: { text: 'Old reply' } });
      await http()
        .patch(route + '/activation')
        .set('Cookie', access)
        .send({ active: true })
        .expect(200);
      expect((await restore()).body.isActive).toBe(true);
    });

    it('validates and autosaves drafts with one winner per revision, supports search, and archives flows', async () => {
      const list = page('company') + '/flows';
      const createdFlow = await http()
        .post(list)
        .set('Cookie', cookie('admin'))
        .send({ name: '  Welcome Flow  ' })
        .expect(201);
      const route = list + '/' + createdFlow.body.id;
      expect(createdFlow.body).toMatchObject({
        name: 'Welcome Flow',
        draftRevision: 1,
        publishedVersionNo: null,
      });
      await http()
        .post(list)
        .set('Cookie', cookie('admin'))
        .send({ name: 'Other Flow' })
        .expect(201);
      await http()
        .get(list + '?search=Welcome&page=1&limit=1')
        .set('Cookie', cookie('admin'))
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            total: 1,
            page: 1,
            limit: 1,
            data: [{ id: createdFlow.body.id }],
          }),
        );
      await http()
        .get(list + '?limit=')
        .set('Cookie', cookie('admin'))
        .expect(400);
      await http()
        .put(route + '/draft')
        .set('Cookie', cookie('admin'))
        .send({
          revision: 1,
          graph,
          triggers,
          publishedVersionNo: 1,
        })
        .expect(400);
      const pending = [1, 2].map(() =>
        http()
          .put(route + '/draft')
          .set('Cookie', cookie('admin'))
          .send({
            revision: 1,
            graph,
            triggers,
          }),
      );
      const responses = await Promise.all(pending);
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(
        responses.find((r) => r.status === 409)?.body.currentRevision,
      ).toBe(2);
      await http()
        .put(route + '/draft/triggers')
        .set('Cookie', cookie('admin'))
        .send({
          revision: 2,
          triggers: [{ ...triggers[1], entryNodeId: 'absent' }],
        })
        .expect(400);
      await http()
        .put(route + '/draft/triggers')
        .set('Cookie', cookie('admin'))
        .send({
          revision: 2,
          triggers: [triggers[0]],
        })
        .expect(200)
        .expect(({ body }) => {
          expect(body.draftRevision).toBe(3);
          expect(body.draftTriggers).toEqual([
            { ...triggers[0], keyword: 'hi', priority: 0 },
          ]);
        });
      await http()
        .patch(route)
        .set('Cookie', cookie('admin'))
        .send({ revision: 3, name: 'Renamed' })
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({ draftRevision: 4, name: 'Renamed' }),
        );
      await http().delete(route).set('Cookie', cookie('admin')).expect(204);
      await http().get(route).set('Cookie', cookie('admin')).expect(404);
      expect(
        (
          await prisma.automationFlow.findUniqueOrThrow({
            where: { id: createdFlow.body.id },
          })
        ).archivedAt,
      ).toBeTruthy();
      expect(
        await prisma.automationFlowVersion.count({
          where: { flowId: createdFlow.body.id },
        }),
      ).toBe(0);
      expect(
        await prisma.automationTrigger.count({
          where: { flowId: createdFlow.body.id },
        }),
      ).toBe(0);
    });

    it('selects only a same-Page published default and clears the selection when archiving the flow', async () => {
      // Seed a previously published flow to cover existing default selections.
      const flowId = await prisma.$transaction(async (tx) => {
        const flow = await tx.automationFlow.create({
          data: {
            pageId: 'company',
            name: 'Published fixture',
            draftGraph: graph,
            draftTriggers: [],
          },
        });
        const identity = { pageId: 'company', flowId: flow.id, number: 1 };
        await tx.automationFlowVersion.create({
          data: { ...identity, graph, formatVersion: 1 },
        });
        await tx.automationTrigger.create({
          data: {
            pageId: 'company',
            flowId: flow.id,
            versionNo: 1,
            kind: 'DEFAULT_REPLY',
            matchKey: 'default',
            entryNodeId: 'welcome',
          },
        });
        await tx.automationFlowVersion.update({
          where: { pageId_flowId_number: identity },
          data: { sealedAt: new Date() },
        });
        await tx.automationFlow.update({
          where: { id: flow.id },
          data: { publishedVersionNo: 1, isActive: true },
        });
        return flow.id;
      });
      await http()
        .patch(page('shop-a') + '/settings')
        .set('Cookie', cookie('a'))
        .send({ defaultFlowId: flowId })
        .expect(404);
      await http()
        .patch(page('company') + '/settings')
        .set('Cookie', cookie('admin'))
        .send({ defaultFlowId: flowId })
        .expect(200)
        .expect(({ body }) => expect(body.defaultFlowId).toBe(flowId));
      await http()
        .delete(page('company') + '/flows/' + flowId)
        .set('Cookie', cookie('admin'))
        .expect(204);
      await http()
        .get(page('company') + '/settings')
        .set('Cookie', cookie('admin'))
        .expect(200)
        .expect(({ body }) => expect(body.defaultFlowId).toBeNull());
      expect(
        await prisma.automationFlowVersion.count({ where: { flowId } }),
      ).toBe(1);
      expect(await prisma.automationTrigger.count({ where: { flowId } })).toBe(
        1,
      );
    });

    it('delivers only the selected default after keyword and session checks', async () => {
      const pageId = 'shop-b';
      const base = page(pageId);
      const auth = cookie('b');
      const createPublished = async (
        name: string,
        graph: object,
        triggers: object[],
      ) => {
        const { body } = await http()
          .post(base + '/flows')
          .set('Cookie', auth)
          .send({ name })
          .expect(201);
        const id = body.id as string;
        const route = base + '/flows/' + id;
        await http()
          .put(route + '/draft')
          .set('Cookie', auth)
          .send({ revision: 1, graph, triggers })
          .expect(200);
        await http()
          .post(route + '/publish')
          .set('Cookie', auth)
          .send({ revision: 2 })
          .expect(201);
        return id;
      };
      const selectDefault = (defaultFlowId: string | null) =>
        http()
          .patch(base + '/settings')
          .set('Cookie', auth)
          .send({ defaultFlowId });
      const activate = (id: string, active = true) =>
        http()
          .patch(base + '/flows/' + id + '/activation')
          .set('Cookie', auth)
          .send({ active });
      const fallback = [{ kind: 'DEFAULT_REPLY', entryNodeId: 'welcome' }];
      const collectGraph = {
        nodes: [
          {
            id: 'welcome',
            type: 'user-input',
            data: { prompt: 'How can we help?', variable: 'request' },
          },
          { id: 'end', type: 'end' },
        ],
        edges: [{ id: 'finish', source: 'welcome', target: 'end' }],
      };
      const oldDefault = await createPublished(
        'Default prompt fixture',
        collectGraph,
        fallback,
      );
      const newDefault = await createPublished(
        'Default text fixture',
        graph,
        fallback,
      );
      const keyword = await createPublished('Prefer keyword fixture', graph, [
        {
          kind: 'KEYWORD',
          keyword: 'docs',
          matchMode: 'EXACT',
          entryNodeId: 'welcome',
        },
        {
          kind: 'KEYWORD',
          keyword: 'billing',
          matchMode: 'CONTAINS',
          entryNodeId: 'welcome',
        },
      ]);
      await selectDefault(oldDefault).expect(409);
      for (const id of [oldDefault, newDefault, keyword])
        await activate(id).expect(200);
      await selectDefault(oldDefault).expect(200);
      await http()
        .patch(base + '/settings')
        .set('Cookie', auth)
        .send({ enabled: true, paused: false })
        .expect(200);

      const sent: unknown[] = [];
      const adapter = new TestAutomationDeliveryAdapter();
      adapter.deliver = async ({ payload }) => {
        sent.push(payload);
        return {
          kind: 'sent',
          providerMessageId: 'default-reply-' + sent.length,
        };
      };
      const routing = new AutomationRoutingService(prisma as never);
      const engine = new AutomationExecutionService(
        prisma as never,
        routing,
        {
          resolve: async () => ({
            canSend: true,
            messaging: { messaging_type: 'RESPONSE' },
          }),
        } as never,
        adapter,
      );
      const conversation = await prisma.conversation.create({
        data: { pageId, customerPsid: 'default-routing-fixture' },
      });
      const scope = { pageId, conversationIds: [conversation.id] };
      const context = { pageId, conversationId: conversation.id };
      let sequence = 0;
      const receive = async (text: string) => {
        const eventId = `default-fixture-${++sequence}`;
        const message = await prisma.message.create({
          data: {
            conversationId: conversation.id,
            metaMessageId: eventId,
            text,
            senderType: 'CUSTOMER',
            senderId: conversation.customerPsid,
            sentAt: new Date(),
          },
        });
        const event = {
          ...context,
          eventId,
          inboundMessageId: message.id,
          source: 'MESSENGER_MESSAGE' as const,
          sourceTimestamp: message.sentAt,
        };
        return { event, result: await engine.acceptEvent(event) };
      };
      const run = async (text: string, expectedFlow: string) => {
        const { event, result } = await receive(text);
        expect(result).toMatchObject({ status: 'QUEUED' });
        expect(
          await prisma.automationExecution.findUnique({
            where: { id: BigInt(result.executionId) },
          }),
        ).toMatchObject({ flowId: expectedFlow, versionNo: 1 });
        await expect(engine.runNext(scope)).resolves.toMatchObject({
          executionId: result.executionId,
          status: 'SUCCEEDED',
        });
        return event;
      };
      await run('docs', keyword);
      await run('need help with billing', keyword);
      const original = await run('unmatched query', oldDefault);
      expect(sent.at(-1)).toMatchObject({
        type: 'text',
        text: 'How can we help?',
      });
      await expect(engine.acceptEvent(original)).resolves.toMatchObject({
        duplicate: true,
      });
      await selectDefault(newDefault)
        .expect(200)
        .expect(({ body }) => {
          expect(body.defaultFlowId).toBe(newDefault);
        });
      const pinned = await prisma.automationSession.findFirstOrThrow({
        where: { ...context, activeSlot: 1 },
      });
      await run('free text with no matching keyword', oldDefault);
      expect(
        await prisma.automationSession.findUniqueOrThrow({
          where: { id: pinned.id },
        }),
      ).toMatchObject({
        status: 'COMPLETED',
        variables: { request: 'free text with no matching keyword' },
      });
      expect(sent).toHaveLength(3);
      await expect(
        engine.acceptEvent({
          ...context,
          source: 'MESSENGER_POSTBACK',
          eventId: 'default-stale-button',
          postbackPayload: 'old-option',
          sourceTimestamp: new Date(),
        }),
      ).resolves.toMatchObject({
        status: 'SKIPPED',
        outcomeCode: 'STALE_INTERACTION',
      });

      await selectDefault(oldDefault).expect(200);
      // Replace the default after routing reads it, before intake creates the session.
      const decide = routing.route.bind(routing);
      const changeDuringRouting = vi
        .spyOn(routing, 'route')
        .mockImplementationOnce(async (input, tx) => {
          const result = await decide(input, tx);
          await selectDefault(newDefault).expect(200);
          return result;
        });
      try {
        expect(
          (await receive('during default replacement')).result,
        ).toMatchObject({
          status: 'SKIPPED',
          outcomeCode: 'ROUTE_NO_LONGER_ELIGIBLE',
        });
      } finally {
        changeDuringRouting.mockRestore();
      }
      const final = await run('another unmatched query', newDefault);
      await expect(engine.acceptEvent(final)).resolves.toMatchObject({
        duplicate: true,
      });
      await expect(engine.runNext(scope)).resolves.toBeNull();
      expect(sent).toHaveLength(4);

      await selectDefault(oldDefault).expect(200);
      await run('open the old prompt again', oldDefault);
      const waiting = await prisma.automationSession.findFirstOrThrow({
        where: { ...context, activeSlot: 1 },
      });
      await prisma.automationSession.update({
        where: { id: waiting.id },
        data: { expiresAt: new Date(Date.now() - 1_000) },
      });
      await selectDefault(newDefault).expect(200);
      await run('unmatched after expiration', newDefault);
      expect(
        await prisma.automationSession.findUnique({
          where: { id: waiting.id },
        }),
      ).toMatchObject({ status: 'EXPIRED', activeSlot: null });
      await engine.setHumanHandover(pageId, conversation.id, true);
      expect(
        (await receive('unmatched during manual pause')).result,
      ).toMatchObject({ status: 'SKIPPED', outcomeCode: 'HUMAN_HANDOVER' });
      await expect(engine.runNext(scope)).resolves.toBeNull();
      await activate(newDefault, false).expect(200);
      await http()
        .get(base + '/settings')
        .set('Cookie', auth)
        .expect(200)
        .expect(({ body }) => expect(body.defaultFlowId).toBeNull());
      await selectDefault(null).expect(200);
      await engine.setHumanHandover(pageId, conversation.id, false);
      expect(
        (await receive('unmatched without a default')).result,
      ).toMatchObject({ status: 'SKIPPED', outcomeCode: 'NO_MATCH' });
      await expect(engine.runNext(scope)).resolves.toBeNull();
      for (const id of [oldDefault, newDefault, keyword])
        await http()
          .delete(base + '/flows/' + id)
          .set('Cookie', auth)
          .expect(204);
      await http()
        .patch(base + '/settings')
        .set('Cookie', auth)
        .send({ enabled: false })
        .expect(200);
    });

    it('publishes persisted drafts once per revision and preserves sessions and sealed history', async () => {
      const auth = cookie('a');
      const base = page('shop-a');
      const { body: created } = await http()
        .post(base + '/flows')
        .set('Cookie', auth)
        .send({ name: 'Publish API' })
        .expect(201);
      const route = base + '/flows/' + created.id;
      await http()
        .patch(route + '/activation')
        .set('Cookie', auth)
        .send({ active: true })
        .expect(409);
      await http()
        .post(route + '/validate')
        .set('Cookie', auth)
        .expect(400);
      await http()
        .put(route + '/draft')
        .set('Cookie', auth)
        .send({ revision: 1, graph, triggers })
        .expect(200);
      const saved = await prisma.automationFlow.findUniqueOrThrow({
        where: { id: created.id },
      });
      expect(saved.draftGraph).toEqual(graph);
      expect(saved.draftRevision).toBe(2);
      await http()
        .post(route + '/validate')
        .set('Cookie', auth)
        .expect(200)
        .expect(({ body }) =>
          expect(body).toEqual({ valid: true, draftRevision: 2 }),
        );
      await http()
        .post(route + '/publish')
        .set('Cookie', cookie('b'))
        .send({ revision: 2 })
        .expect(404);
      const result = await Promise.all(
        [1, 2].map(() =>
          http()
            .post(route + '/publish')
            .set('Cookie', auth)
            .send({ revision: 2 }),
        ),
      );
      expect(result.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(result.find((r) => r.status === 201)?.body).toMatchObject({
        draftRevision: 3,
        publishedVersionNo: 1,
        isActive: false,
      });
      const identity = { pageId: 'shop-a', flowId: created.id, number: 1 };
      const version = await prisma.automationFlowVersion.findUniqueOrThrow({
        where: { pageId_flowId_number: identity },
        include: { triggers: true },
      });
      expect(version.sealedAt).toBeInstanceOf(Date);
      expect(version.triggers).toHaveLength(2);
      await expect(
        prisma.automationFlowVersion.update({
          where: { pageId_flowId_number: identity },
          data: { graph: {} },
        }),
      ).rejects.toThrow();
      await expect(
        prisma.automationTrigger.delete({
          where: { id: version.triggers[0].id },
        }),
      ).rejects.toThrow();
      await http()
        .patch(route + '/activation')
        .set('Cookie', auth)
        .send({ active: true })
        .expect(200);
      await http()
        .patch(base + '/settings')
        .set('Cookie', auth)
        .send({ defaultFlowId: created.id })
        .expect(200);
      const conversation = await prisma.conversation.create({
        data: { pageId: 'shop-a', customerPsid: 'pinned-test' },
      });
      const session = await prisma.automationSession.create({
        data: {
          pageId: 'shop-a',
          conversationId: conversation.id,
          flowId: created.id,
          versionNo: 1,
          status: 'RUNNING',
          activeSlot: 1,
        },
      });
      await http()
        .put(route + '/draft/triggers')
        .set('Cookie', auth)
        .send({ revision: 3, triggers: [triggers[0]] })
        .expect(200);
      await http()
        .post(route + '/publish')
        .set('Cookie', auth)
        .send({ revision: 4 })
        .expect(409);
      await http()
        .patch(base + '/settings')
        .set('Cookie', auth)
        .send({ defaultFlowId: null })
        .expect(200);
      await http()
        .post(route + '/publish')
        .set('Cookie', auth)
        .send({ revision: 4 })
        .expect(201)
        .expect(({ body }) =>
          expect(body).toMatchObject({ publishedVersionNo: 2, isActive: true }),
        );
      expect(
        (
          await prisma.automationSession.findUniqueOrThrow({
            where: { id: session.id },
          })
        ).versionNo,
      ).toBe(1);
      await http()
        .get(route + '/versions?page=1&limit=1')
        .set('Cookie', auth)
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({ total: 2, data: [{ number: 2 }] }),
        );
      await http()
        .get(route + '/versions/1')
        .set('Cookie', auth)
        .expect(200)
        .expect(({ body }) => expect(body.triggers).toHaveLength(2));
      await http()
        .get(route + '/versions/1')
        .set('Cookie', cookie('b'))
        .expect(404);
      await http()
        .get(route + '/versions/01x')
        .set('Cookie', auth)
        .expect(400);
      const second = await http()
        .post(base + '/flows')
        .set('Cookie', auth)
        .send({ name: 'Another active flow' })
        .expect(201);
      const other = base + '/flows/' + second.body.id;
      await http()
        .put(other + '/draft')
        .set('Cookie', auth)
        .send({ revision: 1, graph, triggers })
        .expect(200);
      await http()
        .post(other + '/publish')
        .set('Cookie', auth)
        .send({ revision: 2 })
        .expect(201);
      await http()
        .patch(other + '/activation')
        .set('Cookie', auth)
        .send({ active: true })
        .expect(409);
      await http()
        .put(other + '/draft/triggers')
        .set('Cookie', auth)
        .send({
          revision: 3,
          triggers: [{ ...triggers[0], priority: 1 }, triggers[1]],
        })
        .expect(200);
      await http()
        .post(other + '/publish')
        .set('Cookie', auth)
        .send({ revision: 4 })
        .expect(201);
      await http()
        .patch(other + '/activation')
        .set('Cookie', auth)
        .send({ active: true })
        .expect(200);
      expect(
        await prisma.automationFlow.count({
          where: { pageId: 'shop-a', isActive: true },
        }),
      ).toBe(2);
      await http()
        .patch(base + '/settings')
        .set('Cookie', auth)
        .send({ defaultFlowId: second.body.id })
        .expect(200);
      await http()
        .patch(other + '/activation')
        .set('Cookie', auth)
        .send({ active: false })
        .expect(200);
      await http()
        .get(base + '/settings')
        .set('Cookie', auth)
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({ enabled: false, defaultFlowId: null }),
        );
    });

    it('uploads protected media, publishes durable references, and sends a copied asset through the worker', async () => {
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1sAAAAASUVORK5CYII=',
        'base64',
      );
      const source = page('shop-a');
      const target = page('shop-a-2');
      const upload = (actor: string, type = 'image', bytes = png) =>
        http()
          .post(source + '/media')
          .set('Cookie', cookie(actor))
          .field('mediaType', type)
          .attach('file', bytes, {
            filename: 'picture.png',
            contentType: 'image/png',
          });
      await upload('b').expect(404);
      await upload('staff').expect(403);
      await upload(
        'a',
        'image',
        Buffer.from('<svg onload="alert(1)"/>'),
      ).expect(415);
      await upload('a', 'image', Buffer.alloc(10 * 1024 * 1024 + 1)).expect(
        413,
      );
      const { body: asset } = await upload('a').expect(201);
      const stored = await prisma.automationMedia.findUniqueOrThrow({
        where: { id: asset.mediaId },
      });
      try {
        expect(asset).toMatchObject({
          mediaType: 'image',
          mimeType: 'image/png',
          size: png.length,
        });
        await http().get(asset.previewUrl).expect(401);
        await http()
          .get(asset.previewUrl)
          .set('Cookie', cookie('b'))
          .expect(404);
        await http()
          .get(asset.previewUrl)
          .set('Cookie', cookie('a'))
          .expect(200)
          .expect('Content-Type', /image\/png/)
          .expect('X-Content-Type-Options', 'nosniff');
        const link = new URL(asset.deliveryUrl);
        await http().get(link.pathname).expect(404);
        await http()
          .get(link.pathname + link.search)
          .set('Range', 'bytes=0-7')
          .expect(206)
          .expect('Content-Range', `bytes 0-7/${png.length}`);
        link.searchParams.set('expires', '1000000000');
        await http()
          .get(link.pathname + link.search)
          .expect(404);

        const mediaGraph = {
          nodes: [
            {
              id: 'media',
              type: 'media',
              data: { mediaType: 'image', mediaId: asset.mediaId },
            },
          ],
          edges: [],
        };
        const mediaTriggers = [
          {
            kind: 'KEYWORD',
            keyword: 'automation-upload-test',
            matchMode: 'EXACT',
            entryNodeId: 'media',
          },
        ];
        const makeFlow = (base: string, owner: string) =>
          http()
            .post(base + '/flows')
            .set('Cookie', cookie(owner))
            .send({ name: 'Uploaded media fixture' })
            .expect(201);
        const foreign = await makeFlow(target, 'a');
        await http()
          .put(target + '/flows/' + foreign.body.id + '/draft')
          .set('Cookie', cookie('a'))
          .send({ revision: 1, graph: mediaGraph, triggers: mediaTriggers })
          .expect(400);
        const sourceFlow = await makeFlow(source, 'a');
        await http()
          .put(source + '/flows/' + sourceFlow.body.id + '/draft')
          .set('Cookie', cookie('a'))
          .send({
            revision: 1,
            graph: {
              nodes: [
                {
                  id: 'media',
                  type: 'media',
                  data: { mediaType: 'image', url: asset.deliveryUrl },
                },
              ],
              edges: [],
            },
            triggers: mediaTriggers,
          })
          .expect(400);
        await http()
          .put(source + '/flows/' + sourceFlow.body.id + '/draft')
          .set('Cookie', cookie('a'))
          .send({ revision: 1, graph: mediaGraph, triggers: mediaTriggers })
          .expect(200);
        await http()
          .post(source + '/flows/' + sourceFlow.body.id + '/publish')
          .set('Cookie', cookie('a'))
          .send({ revision: 2 })
          .expect(201)
          .expect(({ body }) => expect(body.version.graph).toEqual(mediaGraph));
        const { body: template } = await http()
          .post(templates)
          .set('Cookie', cookie('ceo'))
          .send({
            name: 'Uploaded media template',
            pageId: 'shop-a',
            sourcePageId: 'shop-a',
            graph: mediaGraph,
            triggers: mediaTriggers,
          })
          .expect(201);
        const templatePath = templates + '/' + template.id;
        const { body: copy } = await http()
          .post(templatePath + '/copy')
          .set('Cookie', cookie('a'))
          .send({ pageId: 'shop-a-2' })
          .expect(201);
        const copiedId = copy.draftGraph.nodes[0].data.mediaId;
        expect(copiedId).not.toBe(asset.mediaId);
        expect(
          await prisma.automationMedia.findUnique({ where: { id: copiedId } }),
        ).toMatchObject({ pageId: 'shop-a-2', storageId: stored.storageId });
        await http()
          .delete(templatePath + '?pageId=shop-a')
          .set('Cookie', cookie('ceo'))
          .expect(204);
        const copyPath = target + '/flows/' + copy.id;
        await http()
          .post(copyPath + '/publish')
          .set('Cookie', cookie('a'))
          .send({ revision: 1 })
          .expect(201);
        await http()
          .patch(copyPath + '/activation')
          .set('Cookie', cookie('a'))
          .send({ active: true })
          .expect(200);
        await http()
          .patch(target + '/settings')
          .set('Cookie', cookie('a'))
          .send({ enabled: true })
          .expect(200);
        await prisma.facebookPage.update({
          where: { id: 'shop-a-2' },
          data: { pageAccessTokenEncrypted: 'media-test-token' },
        });
        const conversation = await prisma.conversation.create({
          data: { pageId: 'shop-a-2', customerPsid: 'uploaded-media-customer' },
        });
        const message = await prisma.message.create({
          data: {
            conversationId: conversation.id,
            senderType: 'CUSTOMER',
            senderId: conversation.customerPsid,
            text: 'automation-upload-test',
            metaMessageId: 'automation-upload-event',
            sentAt: new Date(),
          },
        });
        const scope = new MessengerAutomationScope(
          new ConfigService({ MESSENGER_AUTOMATION_ENABLED: 'true' }),
          prisma as never,
        );
        const send = vi.fn(
          async (input: {
            dispatch: (
              start: () => Promise<Response>,
            ) => Promise<Response | null>;
          }) => {
            const result = await input.dispatch(
              async () => new Response(null, { status: 200 }),
            );
            return result
              ? { kind: 'sent', messageId: 'uploaded-media-reply' }
              : { kind: 'blocked' };
          },
        );
        const delivery = new MessengerAutomationDelivery(
          prisma as never,
          scope,
          {
            ownsMessengerThread: async () => true,
            sendAutomationMessage: send,
          } as never,
          {
            emitNewMessage: async () => {},
            emitConversationUpdated: async () => {},
          } as never,
          app.get(AutomationMediaService),
        );
        const engine = new AutomationExecutionService(
          prisma as never,
          new AutomationRoutingService(prisma as never),
          {
            resolve: async () => ({
              canSend: true,
              messaging: { messaging_type: 'RESPONSE' },
            }),
          } as never,
          delivery,
        );
        await engine.acceptEvent({
          pageId: 'shop-a-2',
          conversationId: conversation.id,
          source: 'MESSENGER_MESSAGE',
          eventId: message.metaMessageId,
          inboundMessageId: message.id,
          sourceTimestamp: message.sentAt,
        });
        await expect(
          engine.runNext({
            pageId: 'shop-a-2',
            conversationIds: [conversation.id],
          }),
        ).resolves.toMatchObject({ status: 'SUCCEEDED' });
        expect(send).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            pageMetaId: '112',
            message: {
              attachment: {
                type: 'image',
                payload: {
                  url: expect.stringContaining(
                    `/automation/media/${copiedId}/delivery?`,
                  ),
                },
              },
            },
          }),
        );
        await http()
          .get('/api/v1/attachments/uploaded-media-reply/download')
          .set('Cookie', cookie('a'))
          .expect(200)
          .expect('Content-Type', /image\/png/);
        await http()
          .get('/api/v1/attachments/uploaded-media-reply/download')
          .set('Cookie', cookie('b'))
          .expect(404);
        await http()
          .patch(target + '/settings')
          .set('Cookie', cookie('a'))
          .send({ enabled: false })
          .expect(200);
        await http().delete(copyPath).set('Cookie', cookie('a')).expect(204);
      } finally {
        if (/^[0-9a-f-]{36}$/.test(stored.storageId)) {
          await unlink(
            join(repoRoot, 'storage', 'inbox', `${stored.storageId}.png`),
          );
        }
      }
    });

    it('uploads native voice audio and builds the automation Messenger audio delivery', async () => {
      const pcm = Buffer.alloc(16044);
      pcm.write('RIFF', 0);
      pcm.writeUInt32LE(pcm.length - 8, 4);
      pcm.write('WAVEfmt ', 8);
      pcm.writeUInt32LE(16, 16);
      pcm.writeUInt16LE(1, 20);
      pcm.writeUInt16LE(1, 22);
      pcm.writeUInt32LE(8000, 24);
      pcm.writeUInt32LE(16000, 28);
      pcm.writeUInt16LE(2, 32);
      pcm.writeUInt16LE(16, 34);
      pcm.write('data', 36);
      pcm.writeUInt32LE(16000, 40);
      const { body: asset } = await http()
        .post(page('shop-a') + '/media')
        .set('Cookie', cookie('a'))
        .field('mediaType', 'audio')
        .attach('file', pcm, {
          filename: 'recording.wav',
          contentType: 'audio/wav',
        })
        .expect(201);
      const stored = await prisma.automationMedia.findUniqueOrThrow({
        where: { id: asset.mediaId },
      });
      try {
        expect(asset).toMatchObject({
          mediaType: 'audio',
          mimeType: 'audio/wav',
          durationSeconds: 1,
        });
        await http()
          .get(asset.previewUrl)
          .set('Cookie', cookie('a'))
          .expect(200)
          .expect('Content-Type', /audio\/wav/);
        await http()
          .get(asset.previewUrl)
          .set('Cookie', cookie('b'))
          .expect(404);
        await http()
          .patch(page('shop-a') + '/settings')
          .set('Cookie', cookie('a'))
          .send({ enabled: true })
          .expect(200);
        await prisma.facebookPage.update({
          where: { id: 'shop-a' },
          data: { pageAccessTokenEncrypted: 'voice-test-token' },
        });
        const conversation = await prisma.conversation.create({
          data: { pageId: 'shop-a', customerPsid: 'voice-test-customer' },
        });
        const scope = new MessengerAutomationScope(
          new ConfigService({ MESSENGER_AUTOMATION_ENABLED: 'true' }),
          prisma as never,
        );
        const send = vi.fn(
          async (input: {
            dispatch: (
              start: () => Promise<Response>,
            ) => Promise<Response | null>;
          }) => {
            const response = await input.dispatch(
              async () => new Response(null, { status: 200 }),
            );
            return response
              ? { kind: 'sent', messageId: 'voice-automation-reply' }
              : { kind: 'blocked' };
          },
        );
        const uploadAttachment = vi.fn(
          async (input: { mimeType: string; buffer: Buffer }) => {
            expect(input.mimeType).toBe('audio/wav');
            expect(input.buffer).toEqual(pcm);
            return { attachment_id: 'meta-voice-attachment' };
          },
        );
        const delivery = new MessengerAutomationDelivery(
          prisma as never,
          scope,
          { sendAutomationMessage: send, uploadAttachment } as never,
          {
            emitNewMessage: async () => {},
            emitConversationUpdated: async () => {},
          } as never,
          app.get(AutomationMediaService),
        );
        const result = await delivery.deliver({
          pageId: 'shop-a',
          conversationId: conversation.id,
          executionId: 1n,
          stepKey: 'voice-step',
          payload: {
            type: 'media',
            mediaType: 'audio',
            mediaId: asset.mediaId,
          },
          dispatch: async (start) => start(),
        });
        expect(result).toMatchObject({
          kind: 'sent',
          providerMessageId: 'voice-automation-reply',
        });
        expect(uploadAttachment).toHaveBeenCalledOnce();
        expect(send).toHaveBeenCalledWith(
          expect.objectContaining({
            message: {
              attachment: {
                type: 'audio',
                payload: { attachment_id: 'meta-voice-attachment' },
              },
            },
          }),
        );
        uploadAttachment.mockRejectedValueOnce(
          new Error('temporary upload failure'),
        );
        const failed = await delivery.deliver({
          pageId: 'shop-a',
          conversationId: conversation.id,
          executionId: 2n,
          stepKey: 'voice-retry',
          payload: {
            type: 'media',
            mediaType: 'audio',
            mediaId: asset.mediaId,
          },
          dispatch: async (start) => start(),
        });
        expect(failed).toMatchObject({
          kind: 'not_sent_retryable',
          code: 'FACEBOOK_AUDIO_UPLOAD_FAILED',
        });
        expect(send).toHaveBeenCalledTimes(1);
      } finally {
        await unlink(
          join(repoRoot, 'storage', 'inbox', `${stored.storageId}.wav`),
        ).catch(() => undefined);
      }
    });

    it('serializes authorized agent claims and sends once per handover even on uncertain delivery', async () => {
      const pageId = 'company';
      const settings = page(pageId) + '/settings';
      const patch = (body: object) =>
        http().patch(settings).set('Cookie', cookie('admin')).send(body);
      await http()
        .get(settings)
        .set('Cookie', cookie('admin'))
        .expect(200)
        .expect(({ body }) => expect(body.agentWelcomeEnabled).toBe(false));
      await patch({ agentWelcomeEnabled: true }).expect(400);
      await patch({ agentWelcomeMessageTemplate: '{{customer_name}}' }).expect(
        400,
      );
      const c = await prisma.conversation.create({
        data: { pageId, customerPsid: 'claim-test' },
      });
      const path = '/conversations/' + c.id;
      const claim = (name: string) =>
        http()
          .post(path + '/claim')
          .set('Cookie', cookie(name));
      const resume = () =>
        http()
          .post(path + '/automation/resume')
          .set('Cookie', cookie('staff'))
          .expect(200);
      await http()
        .post(path + '/claim')
        .expect(401);
      await claim('a').expect(404);
      await claim('staff').expect(403);
      const permission = await prisma.permission.findUniqueOrThrow({
        where: { slug: 'inbox.reply' },
      });
      for (const name of ['STAFF', 'ADMIN'])
        await prisma.role.update({
          where: { name },
          data: {
            permissions: { create: { permissionId: permission.id } },
          },
        });
      await prisma.facebookPage.update({
        where: { id: pageId },
        data: { pageAccessTokenEncrypted: 'claim-test' },
      });
      const config = app.get(ConfigService);
      const facebook = app.get(FacebookSendService);
      const owner = vi
        .spyOn(facebook, 'ownsMessengerThread')
        .mockResolvedValue(true);
      const send = vi
        .spyOn(facebook, 'sendAutomationMessage')
        .mockImplementation(async (input) => {
          const response = await input.dispatch(async () => new Response());
          return response
            ? { kind: 'sent', messageId: 'claim-mid' }
            : { kind: 'blocked' };
        });
      const emitted = vi.spyOn(app.get(ChatGateway), 'emitNewMessage');
      config.set('MESSENGER_AUTOMATION_ENABLED', 'true');
      config.set('MESSENGER_AUTOMATION_TEST_MODE', 'false');
      try {
        await claim('staff')
          .expect(200)
          .expect(({ body }) => expect(body.welcomeStatus).toBe('SKIPPED'));
        await resume();
        await patch({
          enabled: true,
          paused: false,
          agentWelcomeEnabled: true,
          agentWelcomeMessageTemplate:
            'Hello from {{agent_name}} at {{page_name}}',
        }).expect(200);
        await claim('staff')
          .expect(200)
          .expect(({ body }) => expect(body.welcomeStatus).toBe('SKIPPED'));
        await resume();
        await prisma.message.create({
          data: {
            conversationId: c.id,
            senderType: 'CUSTOMER',
            senderId: c.customerPsid,
            text: 'help',
            metaMessageId: 'claim-inbound',
            sentAt: new Date(),
          },
        });
        owner.mockResolvedValueOnce(false);
        await claim('staff')
          .expect(200)
          .expect(({ body }) => expect(body.welcomeStatus).toBe('SKIPPED'));
        await resume();
        expect(send).not.toHaveBeenCalled();
        const results = await Promise.all([claim('staff'), claim('admin')]);
        expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
        const winner = results[0].status === 200 ? 'staff' : 'admin';
        const first = results.find((r) => r.status === 200)!.body;
        expect(first.welcomeStatus).toBe('SENT');
        await claim(winner)
          .expect(200)
          .expect(({ body }) => expect(body.claimId).toBe(first.claimId));
        expect(send).toHaveBeenCalledOnce();
        expect(send.mock.calls[0][0].message).toEqual({
          text: 'Hello from ' + winner + ' at Company',
        });
        expect(
          await prisma.message.findUnique({
            where: { metaMessageId: 'claim-mid' },
          }),
        ).toMatchObject({
          agentId: actors[winner],
          conversationId: c.id,
          text: 'Hello from ' + winner + ' at Company',
        });
        expect(emitted).toHaveBeenCalledWith(
          expect.objectContaining({ pageId, conversationId: c.id }),
        );
        expect(
          await prisma.conversation.findUnique({ where: { id: c.id } }),
        ).toMatchObject({
          assignedAgentId: actors[winner],
          automationPausedAt: expect.any(Date),
        });
        const next = winner === 'admin' ? 'staff' : 'admin';
        await prisma.conversation.update({
          where: { id: c.id },
          data: { assignedAgentId: actors[next] },
        });
        await claim(next)
          .expect(200)
          .expect(({ body }) => expect(body.claimId).toBe(first.claimId));
        expect(send).toHaveBeenCalledOnce();
        await resume();
        expect(
          await prisma.conversation.findUnique({ where: { id: c.id } }),
        ).toMatchObject({ assignedAgentId: null, automationPausedAt: null });
        send.mockResolvedValueOnce({ kind: 'rejected' });
        await claim('staff')
          .expect(200)
          .expect(({ body }) => expect(body.welcomeStatus).toBe('FAILED'));
        await claim('staff')
          .expect(200)
          .expect(({ body }) => expect(body.welcomeStatus).toBe('FAILED'));
        await resume();
        send.mockImplementationOnce(async (input) => {
          await input.dispatch(async () => {
            throw new Error('lost response');
          });
          return { kind: 'unknown' };
        });
        await claim('staff')
          .expect(200)
          .expect(({ body }) =>
            expect(body.welcomeStatus).toBe('NEEDS_REVIEW'),
          );
        await claim('staff')
          .expect(200)
          .expect(({ body }) =>
            expect(body.welcomeStatus).toBe('NEEDS_REVIEW'),
          );
        expect(send).toHaveBeenCalledTimes(3);
      } finally {
        config.set('MESSENGER_AUTOMATION_ENABLED', 'false');
        owner.mockRestore();
        send.mockRestore();
        emitted.mockRestore();
      }
    });

    it('isolates Company and Merchant template libraries, including for CEO', async () => {
      const make = (context: string, who: string, extra: object = {}) =>
        http()
          .post(templates)
          .set('Cookie', cookie(who))
          .send({
            pageId: context,
            name: 'Library greeting',
            key: 'library-greeting',
            graph,
            triggers,
            ...extra,
          });
      await make('shop-b', 'a').expect(404);
      await make('shop-a', 'ceo', { sourcePageId: 'company' }).expect(404);
      const merchant = (
        await make('shop-a', 'a', { sourcePageId: 'SHOP-A' }).expect(201)
      ).body;
      expect(merchant.sourcePageId).toBe('shop-a');
      const merchantB = (await make('shop-b', 'b').expect(201)).body;
      const company = (await make('company', 'admin').expect(201)).body;
      await make('company-2', 'admin').expect(409);
      const merchantRoute = templates + '/' + merchant.id;
      const companyRoute = templates + '/' + company.id;
      await http().get(templates).set('Cookie', cookie('ceo')).expect(400);
      for (const [context, expected] of [
        ['shop-a-2', merchant.id],
        ['company-2', company.id],
        ['shop-b', merchantB.id],
        ['shop-b-2', merchantB.id],
      ] as const) {
        await http()
          .get(templates + '?pageId=' + context + '&search=library')
          .set('Cookie', cookie('ceo'))
          .expect(200)
          .expect(({ body }) =>
            expect(body.data.map((r: { id: string }) => r.id)).toEqual(
              expected ? [expected] : [],
            ),
          );
      }
      for (const context of ['shop-b', 'shop-b-2', 'company', 'company-2']) {
        const hidden = merchantRoute + '?pageId=' + context;
        await http().get(hidden).set('Cookie', cookie('ceo')).expect(404);
        await http()
          .patch(hidden)
          .set('Cookie', cookie('ceo'))
          .send({ revision: 1, name: 'Denied' })
          .expect(404);
        await http().delete(hidden).set('Cookie', cookie('ceo')).expect(404);
        await http()
          .post(merchantRoute + '/copy')
          .set('Cookie', cookie('ceo'))
          .send({ pageId: context })
          .expect(404);
      }
      for (const context of ['shop-a', 'shop-a-2', 'shop-b', 'shop-b-2']) {
        const hidden = companyRoute + '?pageId=' + context;
        await http().get(hidden).set('Cookie', cookie('ceo')).expect(404);
        await http()
          .patch(hidden)
          .set('Cookie', cookie('ceo'))
          .send({ revision: 1, name: 'Denied' })
          .expect(404);
        await http().delete(hidden).set('Cookie', cookie('ceo')).expect(404);
        await http()
          .post(companyRoute + '/copy')
          .set('Cookie', cookie('ceo'))
          .send({ pageId: context })
          .expect(404);
      }
      await http()
        .get(merchantRoute + '?pageId=shop-b')
        .set('Cookie', cookie('b'))
        .expect(404);
      await http()
        .get(templates + '/' + merchantB.id + '?pageId=shop-a')
        .set('Cookie', cookie('ceo'))
        .expect(404);
      await http()
        .patch(templates + '/' + merchantB.id + '?pageId=shop-a')
        .set('Cookie', cookie('ceo'))
        .send({ revision: 1, name: 'Denied' })
        .expect(404);
      await http()
        .delete(templates + '/' + merchantB.id + '?pageId=shop-a')
        .set('Cookie', cookie('ceo'))
        .expect(404);
      await http()
        .post(merchantRoute + '/copy')
        .set('Cookie', cookie('b'))
        .send({ pageId: 'shop-a-2' })
        .expect(404);
      await http()
        .post(templates + '/' + merchantB.id + '/copy')
        .set('Cookie', cookie('ceo'))
        .send({ pageId: 'shop-a-2' })
        .expect(404);
      await http()
        .get(merchantRoute + '?pageId=shop-a-2')
        .set('Cookie', cookie('b'))
        .expect(404);
      await http()
        .get(templates + '?pageId=shop-b')
        .set('Cookie', cookie('a'))
        .expect(404);
      await http()
        .get(templates + '?pageId=shop-a')
        .set('Cookie', cookie('b'))
        .expect(404);
      await http()
        .post(companyRoute + '/copy')
        .set('Cookie', cookie('ceo'))
        .send({ pageId: 'shop-a' })
        .expect(404);
      await http()
        .post(companyRoute + '/copy')
        .set('Cookie', cookie('admin'))
        .send({ pageId: 'company-2' })
        .expect(201);
      await http()
        .post(companyRoute + '/copy')
        .set('Cookie', cookie('admin'))
        .send({ pageId: 'company' })
        .expect(201);
      await http()
        .post(templates + '/' + merchantB.id + '/copy')
        .set('Cookie', cookie('b'))
        .send({ pageId: 'shop-b-2' })
        .expect(201);
      await http()
        .post(merchantRoute + '/copy')
        .set('Cookie', cookie('a'))
        .send({ pageId: 'SHOP-A' })
        .expect(409)
        .expect(({ body }) =>
          expect(body.code).toBe('TEMPLATE_SOURCE_PAGE_RESTRICTED'),
        );
      const copy = (
        await http()
          .post(merchantRoute + '/copy')
          .set('Cookie', cookie('a'))
          .send({ pageId: 'shop-a-2' })
          .expect(201)
      ).body;
      const flow = page('shop-a-2') + '/flows/' + copy.id;
      await http()
        .post(flow + '/publish')
        .set('Cookie', cookie('a'))
        .send({ revision: 1 })
        .expect(201);
      const edit = merchantRoute + '?pageId=shop-a-2';
      await http().get(edit).set('Cookie', cookie('a')).expect(200);
      await http()
        .patch(edit)
        .set('Cookie', cookie('a'))
        .send({ revision: 1, name: 'Updated' })
        .expect(200);
      await http()
        .patch(edit)
        .set('Cookie', cookie('a'))
        .send({ revision: 1, name: 'Stale' })
        .expect(409);
      await http().delete(edit).set('Cookie', cookie('a')).expect(204);
      await http().get(edit).set('Cookie', cookie('a')).expect(404);
      const saved = await prisma.automationFlow.findUniqueOrThrow({
        where: { id: copy.id },
        include: { publishedVersion: true },
      });
      expect(saved).toMatchObject({
        draftGraph: graph,
        sourceTemplateRevision: 1,
        publishedVersion: { graph },
      });

      const unresolved = await prisma.automationTemplate.create({
        data: { name: 'Unresolved', key: 'unresolved', graph, triggers },
      });
      const url = templates + '/' + unresolved.id;
      for (const context of [
        'company',
        'company-2',
        'shop-a',
        'shop-a-2',
        'shop-b',
        'shop-b-2',
      ]) {
        await http()
          .get(templates + '?pageId=' + context + '&search=Unresolved')
          .set('Cookie', cookie('ceo'))
          .expect(200)
          .expect(({ body }) => expect(body.data).toEqual([]));
        await http()
          .get(url + '?pageId=' + context)
          .set('Cookie', cookie('ceo'))
          .expect(404);
        await http()
          .patch(url + '?pageId=' + context)
          .set('Cookie', cookie('ceo'))
          .send({ revision: 1, name: 'Denied' })
          .expect(404);
        await http()
          .delete(url + '?pageId=' + context)
          .set('Cookie', cookie('ceo'))
          .expect(404);
        await http()
          .post(url + '/copy')
          .set('Cookie', cookie('ceo'))
          .send({ pageId: context })
          .expect(404);
      }
    });
  },
);
