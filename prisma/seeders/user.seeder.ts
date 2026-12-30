import * as bcrypt from 'bcrypt';
import { PrismaClient } from '../../src/generated/prisma/client.js';

const merchantEmail = 'merchant@example.com';
const ceoEmail = 'ceo@gmail.com';

export const usersToSeed = [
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
    email: ceoEmail,
    name: 'Test CEO',
    role: 'CEO',
  },
  {
    username: 'merchant',
    email: merchantEmail,
    phone: '0123456789', // Development only.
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

export const roles = [
  'ADMIN',
  'EMPLOYEE',
  'STAFF',
  'SUPERVISOR',
  'MANAGER',
  'CEO',
  'MERCHANT',
  'VISITOR',
];

export async function seedUsers(prisma: PrismaClient) {
  const hashedPassword = await bcrypt.hash('Password123!', 10);

  // Roles and inbox access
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
      description: 'Send replies and attachments in the shared Facebook inbox',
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

  // Default accounts — keep existing passwords and contact details.
  for (const user of usersToSeed) {
    const { role, ...userData } = user;
    const roleId = roleMap[role];

    await prisma.user.upsert({
      where: { email: user.email },
      update: {
        roleId,
        ...(user.email === merchantEmail ? { status: 1 } : {}),
      },
      create: {
        ...userData,
        hashPassword: hashedPassword,
        status: 1,
        roleId,
      },
    });

    if (user.email === merchantEmail && user.phone) {
      await prisma.user.updateMany({
        where: { email: merchantEmail, OR: [{ phone: null }, { phone: '' }] },
        data: { phone: user.phone },
      });
    }
  }

  // Default merchant profile — preserve business and review details on reruns.
  const merchant = await prisma.user.findUniqueOrThrow({
    where: { email: merchantEmail },
    select: { id: true, phone: true, email: true },
  });
  if (!merchant.phone) {
    throw new Error('The default merchant requires a phone number.');
  }
  const electronics = await prisma.businessType.findUniqueOrThrow({
    where: { name: 'Electronics' },
    select: { id: true, name: true },
  });
  const ceo = await prisma.user.findUnique({
    where: { email: ceoEmail },
    select: { id: true },
  });

  await prisma.merchantProfile.upsert({
    where: { userId: merchant.id },
    update: {},
    create: {
      userId: merchant.id,
      businessName: 'Test Merchant Shop',
      businessLocation: 'Phnom Penh',
      businessTypeId: electronics.id,
      otherBusinessType: null,
      approvalStatus: 'APPROVED',
      reviewedById: ceo?.id ?? null,
      reviewedAt: new Date(),
    },
  });
}
