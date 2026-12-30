import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import 'dotenv/config';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { seedBusinessTypes } from './business-type.seeder.js';
import { seedCeoPermissions } from './ceo-permissions.seed.js';
import {
  seedAutomationPermissions,
  seedFacebookPagePermissions,
  seedPermissions,
} from './permission.seeder.js';
import { seedCeoSidebarMenus } from './seed-ceo-sidebar-menus.js';
import { seedSidebarMenus } from './sidebar-menu.seeder.js';
import { seedTicketCategories } from './ticket-category.seeder.js';
import { seedTickets } from './ticket.seeder.js';
import { seedUsers } from './user.seeder.js';

import { checkSeedData } from '../logs/seed-checker.js';
import { SeedCommandError, SeedReport } from '../logs/seed-logger.js';
import { resolveSections, viewSeedData } from '../logs/seed-viewer.js';

const steps = [
  ['Permissions', seedPermissions],
  ['Business types', seedBusinessTypes],
  ['Roles and users', seedUsers],
  ['Sidebar menus', seedSidebarMenus],
  ['CEO permissions', seedCeoPermissions],
  ['CEO sidebar menus', seedCeoSidebarMenus],
  ['Ticket categories', seedTicketCategories],
  ['Tickets', seedTickets],
] as const;

const special = new Map<
  string,
  readonly [string, (prisma: PrismaClient) => Promise<void>]
>([
  ['--business-types', ['Business types', seedBusinessTypes]],
  [
    '--automation-permissions',
    ['Automation permissions', seedAutomationPermissions],
  ],
  [
    '--facebook-page-permissions',
    ['Facebook Page permissions', seedFacebookPagePermissions],
  ],
]);

function readOnlyClient(prisma: PrismaClient) {
  return prisma.$extends({
    query: {
      $allOperations({ operation, args, query }) {
        if (operation !== 'findMany' && operation !== 'findUnique') {
          throw new Error('Unsupported seed inspection operation');
        }
        return query(args);
      },
    },
  });
}

export type SeedReader = ReturnType<typeof readOnlyClient>;

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  const report = new SeedReport(
    mode === '--view'
      ? 'Seed viewer'
      : mode === '--check'
        ? 'Seed check'
        : 'Database seed',
  );
  const prisma = new PrismaClient({
    adapter: new PrismaMariaDb(process.env.DATABASE_URL!),
  });
  let currentStep = mode ?? 'Database seed';
  try {
    if (mode === '--view') {
      const sections = resolveSections(args);
      return await viewSeedData(readOnlyClient(prisma), report, sections);
    }
    if (args.length)
      throw new SeedCommandError('Unexpected arguments for ' + mode);
    if (mode === '--check')
      return await checkSeedData(readOnlyClient(prisma), report);
    const selected = special.get(mode);
    if (mode !== undefined && !selected)
      throw new SeedCommandError('Unknown seed command: ' + mode);
    for (const [label, seed] of selected ? [selected] : steps) {
      currentStep = label;
      const skipped = await seed(prisma);
      if (skipped) report.skip(label + ': ' + skipped);
      else report.record(true, label);
    }
  } catch (error) {
    report.record(
      false,
      error instanceof SeedCommandError
        ? error.message
        : currentStep +
            ' failed. Check database connectivity, schema and access.',
    );
  } finally {
    report.finish();
    await prisma.$disconnect();
  }
}
void main();
