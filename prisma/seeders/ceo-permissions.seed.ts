import { PrismaClient } from '../../src/generated/prisma/client.js';

export async function seedCeoPermissions(prisma: PrismaClient) {
  const ceoRole = await prisma.role.findUnique({
    where: {
      name: 'CEO',
    },
    select: {
      id: true,
      name: true,
    },
  });

  if (!ceoRole) {
    return 'CEO role not found.';
  }

  const permissions = await prisma.permission.findMany({
    select: {
      id: true,
    },
  });

  if (permissions.length === 0) {
    return 'No permissions found. Run permission seed first.';
  }

  await prisma.rolePermission.createMany({
    data: permissions.map((permission) => ({
      roleId: ceoRole.id,
      permissionId: permission.id,
    })),
    skipDuplicates: true,
  });
}
