import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import 'dotenv/config';
import { PrismaClient } from '../../src/generated/prisma/client.js';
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

const adapter = new PrismaMariaDb(process.env.DATABASE_URL!);
const prisma = new PrismaClient({ adapter });

async function seeder() {
  if (process.argv.includes('--automation-permissions')) {
    await seedAutomationPermissions(prisma);
    console.info(
      'Automation permissions seeded. Existing grants were preserved.',
    );
    return;
  }
  if (process.argv.includes('--facebook-page-permissions')) {
    await seedFacebookPagePermissions(prisma);
    console.info(
      'Facebook Page permissions seeded. Existing grants were preserved.',
    );
    return;
  }
  console.time('Total Seed Duration');
  console.info('Starting complete database seeding sequence...\n');

  /**
    @SEED
  */
  // 1. Seed permissions
  await seedPermissions(prisma);

  // 2. Create roles and users
  await seedUsers(prisma);
  await seedFacebookPagePermissions(prisma);
  await seedAutomationPermissions(prisma);

  // 3. Seed sidebar menu records
  await seedSidebarMenus(prisma);

  // 4. Assign all permissions to CEO
  await seedCeoPermissions(prisma);

  // 5. Assign all sidebar menus to CEO
  await seedCeoSidebarMenus(prisma);

  // 6. Other seeders
  await seedTicketCategories(prisma);
  await seedTickets(prisma);

  // !CONSOLE
  console.info('All seeders finished successfully.');
  console.timeEnd('Total Seed Duration');
}

// * SEEDER Engine
seeder()
  .catch((e) => {
    console.error('Seeding failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
