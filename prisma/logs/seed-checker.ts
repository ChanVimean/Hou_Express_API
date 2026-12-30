import type { SeedReader } from '../seeders/seed.js';
import { businessTypes } from '../seeders/business-type.seeder.js';
import { permissions } from '../seeders/permission.seeder.js';
import { sidebarGroups } from '../seeders/sidebar-menu.seeder.js';
import { categories } from '../seeders/ticket-category.seeder.js';
import { roles, usersToSeed } from '../seeders/user.seeder.js';
import type { SeedReport } from './seed-logger.js';

export async function checkSeedData(db: SeedReader, report: SeedReport) {
  // Extra application records are allowed. Only distinct required keys count.
  function verify(label: string, expected: string[], actual: string[]) {
    const required = new Set(expected);
    const found = new Set(actual);
    const missing = [...required].filter((key) => !found.has(key));
    report.record(
      required.size > 0 && !missing.length,
      `${label}: ${required.size - missing.length}/${required.size} required` +
        (missing.length
          ? ` — missing or incorrect: ${missing.join(', ')}`
          : ''),
    );
  }
  const roleRows = await db.role.findMany({ select: { name: true } });
  verify(
    'Roles',
    roles,
    roleRows.map((row) => row.name),
  );
  const users = await db.user.findMany({
    where: { email: { in: usersToSeed.map((user) => user.email) } },
    select: { email: true, role: { select: { name: true } } },
  });
  verify(
    'Default users and roles',
    usersToSeed.map((user) => user.email + ' ' + user.role),
    users.map((user) => user.email + ' ' + user.role.name),
  );
  const perms = await db.permission.findMany({ select: { slug: true } });
  verify(
    'Permissions',
    permissions.map((row) => row.slug),
    perms.map((row) => row.slug),
  );
  const menus = await db.sideBarMenu.findMany({
    where: { isActive: true },
    select: { key: true },
  });
  verify(
    'Active sidebar menus',
    sidebarGroups.flatMap((group) => [
      group.key,
      ...group.items.map((item) => item.key),
    ]),
    menus.map((row) => row.key),
  );
  const types = await db.businessType.findMany({
    select: { name: true, isActive: true, isOther: true },
  });
  verify(
    'Business types',
    businessTypes.map((row) => row.name),
    types.map((row) => row.name),
  );
  report.record(
    types.some((row) => row.name === 'Other' && row.isOther && row.isActive),
    'Active Other business type',
  );
  const cats = await db.ticketCategory.findMany({ select: { name: true } });
  verify(
    'Ticket categories',
    categories.map((row) => row.name),
    cats.map((row) => row.name),
  );
  const ceo = await db.role.findUnique({
    where: { name: 'CEO' },
    select: {
      permissions: { select: { permission: { select: { slug: true } } } },
      sidebarMenus: { select: { menu: { select: { key: true } } } },
    },
  });
  verify(
    'CEO permissions',
    perms.map((row) => row.slug),
    ceo?.permissions.map((row) => row.permission.slug) ?? [],
  );
  verify(
    'CEO active sidebar menus',
    menus.map((row) => row.key),
    ceo?.sidebarMenus.map((row) => row.menu.key) ?? [],
  );
}
