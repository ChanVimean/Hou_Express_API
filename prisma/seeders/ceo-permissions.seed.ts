import { PrismaClient } from '../../src/generated/prisma/client.js';
import { AutomationPermissions, FacebookPagePermissions } from '../../src/common/constants/permission.constants.js';

export async function seedCeoPermissions(prisma: PrismaClient) {
  console.info('\n🌱 Assigning permissions to CEO...\n');

  try {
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
      console.warn('⚠️ CEO role not found. Skipping assignment.\n');
      return;
    }

    const permissions = await prisma.permission.findMany({
      where: { slug: { notIn: [...Object.values(FacebookPagePermissions), ...Object.values(AutomationPermissions)] } },
      select: {
        id: true,
      },
    });

    if (permissions.length === 0) {
      console.warn('⚠️ No permissions found. Run permission seed first.\n');
      return;
    }

    const result = await prisma.rolePermission.createMany({
      data: permissions.map((permission) => ({
        roleId: ceoRole.id,
        permissionId: permission.id,
      })),
      skipDuplicates: true,
    });

    console.info(
      `✅ CEO permission assignment completed.
      Available permissions: ${permissions.length}
      Newly assigned: ${result.count}\n`,
    );
  } catch (error) {
    console.error('❌ Failed to assign CEO permissions:', error);
    throw error;
  }
}
