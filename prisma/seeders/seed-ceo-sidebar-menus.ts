import { PrismaClient } from '../../src/generated/prisma/client.js';

export async function seedCeoSidebarMenus(prisma: PrismaClient) {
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

  const menus = await prisma.sideBarMenu.findMany({
    where: {
      isActive: true,
    },
    select: {
      id: true,
    },
  });

  if (menus.length === 0) {
    return 'No sidebar menus found. Run sidebar menu seed first.';
  }

  await prisma.roleSideBarMenu.createMany({
    data: menus.map((menu) => ({
      roleId: ceoRole.id,
      menuId: menu.id,
    })),
    skipDuplicates: true,
  });
}
