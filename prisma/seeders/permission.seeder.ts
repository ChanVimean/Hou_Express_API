import { PrismaClient } from '../../src/generated/prisma/client.js';

export async function seedPermissions(prisma: PrismaClient) {
  console.info('Seeding Permission...');

  try {
    // Code
    console.info('Permission seeded successfully.\n');
  } catch (error) {
    console.error('Failed while seeding ticket categories:', error);
    throw error;
  }
}
