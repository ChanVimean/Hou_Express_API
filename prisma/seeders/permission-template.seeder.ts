import { PrismaClient } from '../../src/generated/prisma/client.js';

export async function seedPermissionTemplates(prisma: PrismaClient) {
  console.info('Seeding Permission Template...');

  try {
    // Code
    console.info('Permission Template seeded successfully.\n');
  } catch (error) {
    console.error('Failed while seeding ticket categories:', error);
    throw error;
  }
}
