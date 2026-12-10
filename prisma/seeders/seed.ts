import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import 'dotenv/config';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { seedFacebookPages } from './page.seeder.js';
import { seedPermissionTemplates } from './permission-template.seeder.js';
import { seedPermissions } from './permission.seeder.js';
import { seedTicketCategories } from './ticket-category.seeder.js';
import { seedTickets } from './ticket.seeder.js';
import { seedUsers } from './user.seeder.js';

const adapter = new PrismaMariaDb(process.env.DATABASE_URL!);
const prisma = new PrismaClient({ adapter });

async function seeder() {
  console.time('Total Seed Duration');
  console.info('Starting complete database seeding sequence...\n');

  /**
    @SEED
  */
  // ! 1. Seed permissions first
  await seedPermissions(prisma);

  // ! 2. Existing seeders must establish roles before template assignments.
  await seedUsers(prisma);

  // ? Seed default role permission assignments
  await seedPermissionTemplates(prisma);

  await seedFacebookPages(prisma);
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
