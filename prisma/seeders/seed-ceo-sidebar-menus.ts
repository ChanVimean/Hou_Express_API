import { PrismaClient } from '../../src/generated/prisma/client.js';

export async function seedCeoSidebarMenus(prisma: PrismaClient) {
  console.info('\n🌱 Assigning sidebar menus to CEO...\n');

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

    const menus = await prisma.sideBarMenu.findMany({
      where: {
        isActive: true,
      },
      select: {
        id: true,
      },
    });

    if (menus.length === 0) {
      console.warn('⚠️ No sidebar menus found. Run sidebar menu seed first.\n');
      return;
    }

    const result = await prisma.roleSideBarMenu.createMany({
      data: menus.map((menu) => ({
        roleId: ceoRole.id,
        menuId: menu.id,
      })),
      skipDuplicates: true,
    });

    console.info(
      `✅ CEO sidebar menu assignment completed.
      Available menus: ${menus.length}
      Newly assigned: ${result.count}\n`,
    );
  } catch (error) {
    console.error('❌ Failed to assign sidebar menus to CEO:', error);
    throw error;
  }
}
