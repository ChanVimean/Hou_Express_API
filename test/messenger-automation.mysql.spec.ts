import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import mariadb, { type Connection } from 'mariadb';

const databaseUrl = process.env.MESSENGER_AUTOMATION_TEST_DATABASE_URL;
const workflowTestDatabase = 'messenger_automation_test_' + randomBytes(8).toString('hex');
const repo = fileURLToPath(new URL('../', import.meta.url));
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

describe.skipIf(!databaseUrl)('Messenger automation database guards on MySQL', () => {
  let admin: Connection;
  let db: Connection;
  let competitor: Connection;
  let created = false;

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (url.protocol !== 'mysql:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      throw new Error('Automation tests require loopback MySQL and use a disposable database');
    }

    const credentials = {
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port: Number(url.port || 3306),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      timezone: '+00:00',
    };
    admin = await mariadb.createConnection(credentials);
    await admin.query('CREATE DATABASE ' + workflowTestDatabase);
    created = true;
    url.pathname = '/' + workflowTestDatabase;
    const deployed = spawnSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy',
      '--config', 'prisma7.config.ts'], {
      cwd: repo,
      env: { ...process.env, DATABASE_URL: url.toString() },
      encoding: 'utf8',
      timeout: 70_000,
    });
    if (deployed.status !== 0) {
      throw new Error('Disposable Prisma replay failed: ' + (deployed.stderr || deployed.error?.message));
    }

    db = await mariadb.createConnection({ ...credentials, database: workflowTestDatabase });
    competitor = await mariadb.createConnection({ ...credentials, database: workflowTestDatabase });
    for (const connection of [db, competitor]) {
      await connection.query('SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED');
    }
    await db.query(`INSERT INTO facebook_pages (id, metaPageId, name, isActive, connectionStatus, updatedAt)
      VALUES ('page-a','111','Test A',true,'APPROVED',UTC_TIMESTAMP(3)),
             ('page-b','222','Test B',true,'APPROVED',UTC_TIMESTAMP(3))`);
    await db.query(`INSERT INTO automation_settings (pageId, updatedAt)
      VALUES ('page-a',UTC_TIMESTAMP(3)), ('page-b',UTC_TIMESTAMP(3))`);
    expect((await db.query("SELECT enabled FROM automation_settings WHERE pageId='page-a'"))[0].enabled).toEqual(0);
    await db.query("UPDATE automation_settings SET enabled=true WHERE pageId='page-a'");
  }, 85_000);

  afterAll(async () => {
    await db?.end();
    await competitor?.end();
    if (created) await admin.query('DROP DATABASE ' + workflowTestDatabase);
    await admin?.end();
  });

  async function conversation(id: string, page = 'page-a') {
    await db.query('INSERT INTO conversations (id, pageId, customerPsid, updatedAt) VALUES (?, ?, ?, UTC_TIMESTAMP(3))',
      [id, page, id]);
  }

  async function lockConversation(connection: Connection, id: string) {
    await connection.query("SELECT id FROM conversations WHERE pageId='page-a' AND id=? FOR UPDATE", [id]);
  }

  async function insertPostback(connection: Connection, id: string, payload = 'route:support', eventId = id) {
    const insert = await connection.query(`INSERT INTO automation_executions
      (pageId, conversationId, source, eventKey, actionPayload, sourceTimestamp, pageEpoch, conversationEpoch, updatedAt)
      SELECT a.pageId, c.id, 'MESSENGER_POSTBACK', ?, ?, UTC_TIMESTAMP(3), a.runEpoch, c.automationEpoch, UTC_TIMESTAMP(3)
      FROM conversations c JOIN automation_settings a ON a.pageId=c.pageId WHERE c.id=?`,
    [digest(eventId), payload, id]);
    return insert.insertId;
  }

  async function claim(id: bigint, token = randomUUID(), connection = db) {
    await connection.query(`UPDATE automation_executions SET status='RUNNING', leaseToken=?,
      leaseExpiresAt=UTC_TIMESTAMP(3) + INTERVAL 1 MINUTE WHERE id=?`, [token, id]);
    return token;
  }

  it('rolls inbound messages and quick-reply intake back together', async () => {
    await conversation('quick');
    const saveQuickReply = async (key: string) => {
      await db.query(`INSERT INTO messages (id, conversationId, metaMessageId, senderType, senderId, sentAt)
        VALUES ('message-quick','quick','meta-mid-quick','CUSTOMER','customer', UTC_TIMESTAMP(3))`);
      await db.query(`INSERT INTO automation_executions
        (pageId, conversationId, inboundMessageId, source, eventKey, actionPayload, sourceTimestamp,
          pageEpoch, conversationEpoch, updatedAt)
        SELECT a.pageId, c.id, 'message-quick', 'MESSENGER_MESSAGE', ?, 'quick:price', UTC_TIMESTAMP(3),
          a.runEpoch, c.automationEpoch, UTC_TIMESTAMP(3)
        FROM conversations c JOIN automation_settings a ON a.pageId=c.pageId WHERE c.id='quick'`, [key]);
    };
    await db.beginTransaction();
    try {
      await lockConversation(db, 'quick');
      await expect(saveQuickReply(digest('wrong-mid'))).rejects.toThrow('matching inbound message');
    } finally {
      await db.rollback();
    }
    expect(await db.query("SELECT id FROM messages WHERE id='message-quick'")).toHaveLength(0);
    await db.beginTransaction();
    try {
      await lockConversation(db, 'quick');
      await saveQuickReply(digest('meta-mid-quick'));
      await db.commit();
    } finally {
      await db.rollback();
    }
    expect((await db.query("SELECT actionPayload FROM automation_executions WHERE conversationId='quick'"))[0]
      .actionPayload).toBe('quick:price');
    await expect(db.query("DELETE FROM messages WHERE id='message-quick'")).rejects.toMatchObject({ errno: 1451 });
    await expect(db.query("DELETE FROM conversations WHERE id='quick'")).rejects.toMatchObject({ errno: 1451 });
  });

  it('deduplicates concurrent postbacks and prevents out-of-order conversation claims', async () => {
    await conversation('order');
    await db.beginTransaction();
    let contender: Promise<unknown> | undefined;
    let first = 0n;
    try {
      await lockConversation(db, 'order');
      first = await insertPostback(db, 'order');
      contender = (async () => {
        await competitor.beginTransaction();
        try {
          await lockConversation(competitor, 'order');
          await expect(insertPostback(competitor, 'order')).rejects.toMatchObject({ errno: 1062 });
        } finally {
          await competitor.rollback();
        }
      })();
      await db.commit();
    } finally {
      await db.rollback();
      await contender;
    }
    const second = await insertPostback(db, 'order', 'route:support', 'another-tap');
    await expect(claim(second, randomUUID(), competitor)).rejects.toThrow('Earlier conversation execution');
    await claim(first);
    await db.query("UPDATE automation_executions SET status='SKIPPED', leaseToken=NULL, leaseExpiresAt=NULL WHERE id=?", [first]);
    await expect(claim(second)).resolves.toBeTruthy();
    expect(await db.query("SELECT inboundMessageId FROM automation_executions WHERE conversationId='order'")).toEqual(
      [{ inboundMessageId: null }, { inboundMessageId: null }]);
  });

  it('enforces same-Page foreign keys and immutable snapshots after publishing', async () => {
    await db.query(`INSERT INTO automation_flows (id,pageId,name,draftGraph,draftTriggers,updatedAt)
      VALUES ('flow','page-a','Original',JSON_OBJECT('nodes',JSON_ARRAY()),JSON_ARRAY(),UTC_TIMESTAMP(3))`);
    await db.query(`INSERT INTO automation_flow_versions (pageId,flowId,number,graph,formatVersion)
      VALUES ('page-a','flow',1,JSON_OBJECT('nodes',JSON_ARRAY()),1)`);
    await expect(db.query("UPDATE automation_flows SET publishedVersionNo=1 WHERE id='flow'")).rejects.toThrow('must be sealed');
    await db.query(`INSERT INTO automation_triggers (id,pageId,flowId,versionNo,kind,matchKey,entryNodeId)
      VALUES ('trigger','page-a','flow',1,'DEFAULT_REPLY','default','start')`);
    await db.query("UPDATE automation_flow_versions SET sealedAt=UTC_TIMESTAMP(3) WHERE flowId='flow'");
    await db.query("UPDATE automation_flows SET publishedVersionNo=1 WHERE id='flow'");
    await expect(db.query("UPDATE automation_settings SET defaultFlowId='flow' WHERE pageId='page-b'"))
      .rejects.toMatchObject({ errno: 1452 });
    await expect(db.query("UPDATE automation_triggers SET entryNodeId='other' WHERE id='trigger'"))
      .rejects.toThrow('Published trigger cannot be changed');
    await expect(db.query("UPDATE automation_flow_versions SET graph=JSON_OBJECT() WHERE flowId='flow'"))
      .rejects.toThrow('only permits sealing');
    await expect(db.query(`INSERT INTO automation_triggers (id,pageId,flowId,versionNo,kind,matchKey,entryNodeId)
      VALUES ('other-trigger','page-a','flow',1,'DEFAULT_REPLY','default','late')`)).rejects.toThrow('Published trigger');
    await expect(db.query("DELETE FROM facebook_pages WHERE id='page-b'")).rejects.toMatchObject({ errno: 1451 });
  });

  it('serializes active sessions and invalidates queued input across handover and resume', async () => {
    await conversation('handover');
    const beforeHold = await insertPostback(db, 'handover');
    const openHold = (connection: Connection, id: string) => connection.query(`INSERT INTO automation_sessions
      (id,pageId,conversationId,status,activeSlot,updatedAt)
      VALUES (?,'page-a','handover','HUMAN_HANDOVER',1,UTC_TIMESTAMP(3))`, [id]);
    await db.beginTransaction();
    let contender: Promise<unknown> | undefined;
    try {
      await lockConversation(db, 'handover');
      await openHold(db, 'hold-one');
      contender = expect(openHold(competitor, 'hold-two')).rejects.toMatchObject({ errno: 1062 });
      await db.commit();
    } finally {
      await db.rollback();
      await contender;
    }
    await expect(insertPostback(db, 'handover', 'while:paused', 'paused-tap')).rejects.toThrow('intake is disabled');
    await db.query("UPDATE automation_sessions SET status='COMPLETED', activeSlot=NULL, endedAt=UTC_TIMESTAMP(3) WHERE id='hold-one'");
    await expect(claim(beforeHold)).rejects.toThrow('after a pause or handover');
    await db.query("UPDATE automation_executions SET status='SKIPPED' WHERE id=?", [beforeHold]);
    const beforePagePause = await insertPostback(db, 'handover', 'before:page:pause', 'page-pause-tap');
    await db.query("UPDATE automation_settings SET pausedAt=UTC_TIMESTAMP(3) WHERE pageId='page-a'");
    await db.query("UPDATE automation_settings SET pausedAt=NULL WHERE pageId='page-a'");
    await expect(claim(beforePagePause)).rejects.toThrow('after a pause or handover');
    await db.query("UPDATE automation_executions SET status='SKIPPED' WHERE id=?", [beforePagePause]);
    await expect(claim(await insertPostback(db, 'handover', 'after:resume', 'fresh-tap'))).resolves.toBeTruthy();
  });

  it('requires reconciliation after expired outbound dispatch and refuses to re-dispatch a confirmed send', async () => {
    await conversation('outbound');
    const id = await insertPostback(db, 'outbound');
    const token = await claim(id);
    await db.query(`INSERT INTO automation_jobs (id,pageId,executionId,stepKey,kind,updatedAt)
      VALUES ('job','page-a',?,'reply:1','SEND_MESSENGER_REPLY',UTC_TIMESTAMP(3))`, [id]);
    const reserve = (lease: string, connection = db) => connection.query(`UPDATE automation_jobs
      SET status='DISPATCHING', dispatchToken=?, attemptCount=attemptCount+1, dispatchOutcome=NULL
      WHERE id='job' AND status IN ('QUEUED','RETRY_WAIT')`, [lease]);
    const contenders = await Promise.all([reserve(token), reserve(token, competitor)]);
    expect(contenders.map(result => result.affectedRows).sort()).toEqual([0, 1]);
    await db.query(`INSERT INTO automation_jobs (id,pageId,executionId,stepKey,kind,updatedAt)
      VALUES ('second-job','page-a',?,'reply:2','SEND_MESSENGER_REPLY',UTC_TIMESTAMP(3))`, [id]);
    await expect(db.query(`UPDATE automation_jobs SET status='DISPATCHING', dispatchToken=?, attemptCount=1
      WHERE id='second-job'`, [token])).rejects.toMatchObject({ errno: 1062 });
    // Use the test connection's clock to exercise lease expiry without sleeping.
    await db.query("SET timestamp = UNIX_TIMESTAMP(UTC_TIMESTAMP()) + 61");
    try {
      await expect(claim(id)).rejects.toThrow('Reconcile the interrupted outbound');
    } finally {
      await db.query('SET timestamp = DEFAULT');
    }
    await expect(db.query("UPDATE automation_jobs SET status='RETRY_WAIT' WHERE id='job'"))
      .rejects.toThrow('Resolve unknown outbound result');
    await db.query("UPDATE automation_jobs SET status='NEEDS_REVIEW', dispatchOutcome='UNKNOWN' WHERE id='job'");
    await db.query("UPDATE automation_executions SET status='NEEDS_REVIEW', leaseToken=NULL, leaseExpiresAt=NULL WHERE id=?", [id]);
    await expect(db.query("UPDATE automation_executions SET status='RETRY_WAIT' WHERE id=?", [id]))
      .rejects.toThrow('Settle unresolved outbound dispatch');
    await expect(db.query(`UPDATE automation_jobs SET status='SUCCEEDED', dispatchOutcome='CONFIRMED_SENT',
      providerMessageId='confirmed-meta-id' WHERE id='job'`)).rejects.toThrow('requires a new evidence reference');
    await db.query(`UPDATE automation_jobs SET status='SUCCEEDED', dispatchOutcome='CONFIRMED_SENT',
      providerMessageId='confirmed-meta-id', reconciliationRef='test:confirmed-send' WHERE id='job'`);
    await db.query("UPDATE automation_jobs SET status='CANCELLED' WHERE id='second-job'");
    await db.query("UPDATE automation_executions SET status='SUCCEEDED' WHERE id=?", [id]);
    await expect(db.query("UPDATE automation_jobs SET status='RETRY_WAIT' WHERE id='job'"))
      .rejects.toThrow('Terminal outbound job');
    expect((await reserve(randomUUID())).affectedRows).toBe(0);
    expect((await db.query('SELECT status FROM automation_executions WHERE id=?', [id]))[0].status).toBe('SUCCEEDED');
  });
});
