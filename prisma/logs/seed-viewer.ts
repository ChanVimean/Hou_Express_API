import type { SeedReader } from '../seeders/seed.js';
import {
  SeedCommandError,
  logSection,
  truncate,
  type SeedReport,
} from './seed-logger.js';

const sections: Record<string, (db: SeedReader) => Promise<object[]>> = {
  users: async (prisma) => {
    const data = await prisma.user.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        username: true,
        email: true,
        status: true,
        role: { select: { name: true } },
      },
    });

    return data.map((item) => ({
      ID: truncate(item.id, 12),
      Name: truncate(item.name, 22),
      Username: truncate(item.username, 18),
      Email: truncate(item.email, 25),
      Role: truncate(item.role.name),
      Active: item.status === 1 ? 'Yes' : 'No',
    }));
  },
  roles: async (prisma) => {
    const data = await prisma.role.findMany({
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    });

    return data.map((item) => ({
      ID: truncate(item.id, 12),
      Name: truncate(item.name),
    }));
  },
  permissions: async (prisma) => {
    const data = await prisma.permission.findMany({
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
      },
    });

    return data.map((item) => ({
      ID: truncate(item.id, 12),
      Name: truncate(item.name, 24),
      Slug: truncate(item.slug, 30),
      Description: truncate(item.description, 40),
    }));
  },
  'sidebar-menus': async (prisma) => {
    const data = await prisma.sideBarMenu.findMany({
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
      select: {
        id: true,
        key: true,
        label: true,
        parentId: true,
        sortOrder: true,
        isActive: true,
      },
    });

    return data.map((item) => ({
      ID: truncate(item.id, 12),
      Key: truncate(item.key, 24),
      Label: truncate(item.label, 25),
      Parent: item.parentId ? truncate(item.parentId, 12) : 'Root',
      Order: item.sortOrder,
      Active: item.isActive ? 'Yes' : 'No',
    }));
  },
  'business-types': async (prisma) => {
    const data = await prisma.businessType.findMany({
      orderBy: [{ isOther: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        isActive: true,
        isOther: true,
      },
    });

    return data.map((item) => ({
      ID: item.id,
      Name: truncate(item.name, 28),
      Active: item.isActive ? 'Yes' : 'No',
      Other: item.isOther ? 'Yes' : 'No',
    }));
  },
  'ticket-categories': async (prisma) => {
    const data = await prisma.ticketCategory.findMany({
      orderBy: { name: 'asc' },
      select: { id: true, name: true, isActive: true },
    });

    return data.map((item) => ({
      ID: item.id,
      Name: truncate(item.name, 28),
      Active: item.isActive ? 'Yes' : 'No',
    }));
  },
  tickets: async (prisma) => {
    const data = await prisma.ticket.findMany({
      orderBy: { id: 'asc' },
      select: { id: true, ticketNumber: true, status: true, priority: true },
    });
    return data.map((ticket) => ({
      ...ticket,
      ticketNumber: truncate(ticket.ticketNumber),
    }));
  },
};

export function resolveSections(args: string[]) {
  const available = Object.keys(sections);
  const selected = args.length
    ? args.flatMap((arg) => arg.split(',').map((key) => key.trim()))
    : available;
  const unknown = selected.filter((key) => !Object.hasOwn(sections, key));
  if (unknown.length)
    throw new SeedCommandError(
      `Unknown view sections: ${unknown.map((key) => key || '(empty)').join(', ')}. Available: ${available.join(', ')}`,
    );
  return [...new Set(selected)];
}

export async function viewSeedData(
  prisma: SeedReader,
  report: SeedReport,
  selected: string[],
) {
  for (const key of selected) {
    logSection(key);
    const rows = await sections[key](prisma);
    console.table(rows);
    report.record(true, `Total: ${rows.length}`);
  }
}
