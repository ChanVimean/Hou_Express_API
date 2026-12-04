import 'dotenv/config';
import { readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from "../../src/generated/prisma/client.js";

const CONFIRMATION = 'DELETE_INBOX_TEST_DATA';
const confirmation = process.argv[2];

function refuseProduction() {
  const environment = (process.env.NODE_ENV ?? '').toLowerCase();
  const database = (process.env.DATABASE_NAME ?? '').toLowerCase();
  if (environment === 'production' || environment === 'prod') {
    throw new Error('Refusing cleanup: NODE_ENV is production.');
  }
  if (/(^|[-_])(prod|production)([-_]|$)/.test(database)) {
    throw new Error('Refusing cleanup: DATABASE_NAME looks like production.');
  }
}

function prismaClient() {
  const required = ['DATABASE_HOST', 'DATABASE_PORT', 'DATABASE_USER', 'DATABASE_PASSWORD', 'DATABASE_NAME'] as const;
  for (const key of required) {
    if (!process.env[key]) throw new Error(`${key} is required`);
  }
  return new PrismaClient({
    adapter: new PrismaMariaDb({
      host: process.env.DATABASE_HOST!,
      port: Number(process.env.DATABASE_PORT),
      user: process.env.DATABASE_USER!,
      password: process.env.DATABASE_PASSWORD!,
      database: process.env.DATABASE_NAME!,
      connectionLimit: 2,
    }),
  });
}

async function main() {
  refuseProduction();
  const prisma = prismaClient();
  try {
    const conversationIds = (await prisma.conversation.findMany({ select: { id: true } })).map(({ id }) => id);
    const [messages, receipts, mediaUploads, temporaryAttachments] = await Promise.all([
      prisma.message.count({ where: { conversationId: { in: conversationIds } } }),
      prisma.messageSeenReceipt.count({ where: { message: { conversationId: { in: conversationIds } } } }),
      prisma.mediaUpload.count({ where: { conversationId: { in: conversationIds } } }),
      prisma.temporaryAttachment.count({ where: { mediaUpload: { conversationId: { in: conversationIds } } } }),
    ]);
    const files = await filesForCleanup(prisma, conversationIds);
    const counts = {
      conversations: conversationIds.length,
      messages,
      messageSeenReceipts: receipts,
      mediaUploads,
      temporaryAttachments,
      storageFiles: files.length,
    };
    console.log('Development inbox cleanup preview:');
    console.log(JSON.stringify(counts, null, 2));
    if (confirmation !== CONFIRMATION) {
      console.log(`No data was deleted. Re-run with: npx tsx prisma/scripts/cleanup-inbox-test-data.ts ${CONFIRMATION}`);
      return;
    }

    await prisma.$transaction(async (tx) => {
      await tx.messageSeenReceipt.deleteMany({ where: { message: { conversationId: { in: conversationIds } } } });
      await tx.message.deleteMany({ where: { conversationId: { in: conversationIds } } });
      await tx.temporaryAttachment.deleteMany({ where: { mediaUpload: { conversationId: { in: conversationIds } } } });
      await tx.mediaUpload.deleteMany({ where: { conversationId: { in: conversationIds } } });
      await tx.conversation.deleteMany({ where: { id: { in: conversationIds } } });
    });
    await Promise.all(files.map((file: string) => unlink(file).catch(() => undefined)));

    const [remainingConversations, remainingMessages, remainingReceipts, remainingUploads] = await Promise.all([
      prisma.conversation.count(),
      prisma.message.count(),
      prisma.messageSeenReceipt.count(),
      prisma.mediaUpload.count(),
    ]);
    const verification = { remainingConversations, remainingMessages, remainingMessageSeenReceipts: remainingReceipts, remainingMediaUploads: remainingUploads };
    console.log('Cleanup completed.');
    console.log(JSON.stringify(verification, null, 2));
    if (Object.values(verification).some((value) => value !== 0)) {
      throw new Error('Verification failed: conversation-dependent records remain.');
    }
  } finally {
    await prisma.$disconnect();
  }
}

async function filesForCleanup(prisma: PrismaClient, conversationIds: string[]) {
  const [messages, temporaryAttachments] = await Promise.all([
    prisma.message.findMany({ where: { conversationId: { in: conversationIds } }, select: { attachments: true } }),
    prisma.temporaryAttachment.findMany({ where: { mediaUpload: { conversationId: { in: conversationIds } } }, select: { storageKey: true } }),
  ]);
  const keys = new Set(temporaryAttachments.map(({ storageKey }) => storageKey));
  for (const message of messages) {
    if (!Array.isArray(message.attachments)) continue;
    for (const attachment of message.attachments) {
      if (!attachment || typeof attachment !== 'object' || Array.isArray(attachment)) continue;
      const id = typeof attachment.id === 'string' ? attachment.id : undefined;
      if (id) keys.add(id);
    }
  }
  const directory = join(process.cwd(), 'storage', 'inbox');
  const names: string[] = await readdir(directory).catch(() => [] as string[]);
  return names
    .filter((name) => [...keys].some((key) => name === key || name.startsWith(`${key}.`)))
    .map((name) => join(directory, name));
}

await main();
