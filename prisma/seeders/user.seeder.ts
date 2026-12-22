import * as bcrypt from 'bcrypt';
import { PrismaClient } from '../../src/generated/prisma/client.js';

export async function seedUsers(prisma: PrismaClient) {
  console.info('Seeding roles and users...');

  try {
    const hashedPassword = await bcrypt.hash('Password123!', 10);

    const roles = [
      'ADMIN',
      'EMPLOYEE',
      'STAFF',
      'SUPERVISOR',
      'MANAGER',
      'CEO',
      'MERCHANT',
      'VISITOR',
    ];

    const roleRecords = await Promise.all(
      roles.map((name) =>
        prisma.role.upsert({
          where: { name },
          update: {},
          create: { name },
        }),
      ),
    );

    const roleMap = Object.fromEntries(
      roleRecords.map((role) => [role.name, role.id]),
    );

    const replyPermission = await prisma.permission.upsert({
      where: { slug: 'inbox.reply' },
      update: {},
      create: {
        name: 'Inbox reply',
        slug: 'inbox.reply',
        description:
          'Send replies and attachments in the shared Facebook inbox',
      },
    });

    const inboxAgentRoles = [
      'ADMIN',
      'STAFF',
      'SUPERVISOR',
      'MANAGER',
      'EMPLOYEE',
      'CEO',
      'MERCHANT',
    ] as const;
    for (const roleName of inboxAgentRoles) {
      const roleId = roleMap[roleName];
      if (!roleId) continue;
      await prisma.rolePermission.upsert({
        where: {
          roleId_permissionId: { roleId, permissionId: replyPermission.id },
        },
        update: {},
        create: { roleId, permissionId: replyPermission.id },
      });
    }

    const usersToSeed = [
      {
        username: 'admin',
        email: 'admin@gmail.com',
        name: 'System Admin',
        role: 'ADMIN',
      },
      {
        username: 'employee',
        email: 'employee@gmail.com',
        name: 'Test Employee',
        role: 'EMPLOYEE',
      },
      {
        username: 'staff1',
        email: 'staff1@gmail.com',
        name: 'John Staff',
        role: 'STAFF',
      },
      {
        username: 'staff2',
        email: 'staff2@gmail.com',
        name: 'Jennie Staff',
        role: 'STAFF',
      },
      {
        username: 'staff3',
        email: 'staff3@gmail.com',
        name: 'Jin Staff',
        role: 'STAFF',
      },
      {
        username: 'supervisor',
        email: 'supervisor@gmail.com',
        name: 'Test Supervisor',
        role: 'SUPERVISOR',
      },
      {
        username: 'manager',
        email: 'manager@gmail.com',
        name: 'Test Manager',
        role: 'MANAGER',
      },
      {
        username: 'ceo',
        email: 'ceo@gmail.com',
        name: 'Test CEO',
        role: 'CEO',
      },
      {
        username: 'merchant',
        email: 'merchant@example.com',
        name: 'Test Merchant',
        role: 'MERCHANT',
      },
      {
        username: 'visitor',
        email: 'visitor@example.com',
        name: 'Test Visitor',
        role: 'VISITOR',
      },
    ];

    const seededResults = [];

    for (const user of usersToSeed) {
      const { role, ...userData } = user;

      const existing = await prisma.user.findUnique({
        where: { email: user.email },
      });

      const savedUser = existing
        ? await prisma.user.update({
            where: { email: user.email },
            data: {
              roleId: roleMap[role],
            },
          })
        : await prisma.user.create({
            data: {
              ...userData,
              hashPassword: hashedPassword,
              status: 1,
              roleId: roleMap[role],
            },
          });

      seededResults.push({
        id: savedUser.id,
        name: savedUser.name,
        email: savedUser.email,
        role,
      });
    }

    console.table(seededResults);
  } catch (error) {
    console.error('Failed while seeding users:', error);
    throw error;
  }
}
