import { PrismaClient } from '../../src/generated/prisma/client.js';

/**
 * Seeds the Facebook Page configured for local development.
 *
 * Set SEED_FACEBOOK_PAGE_ID to the Meta Page ID and
 * SEED_FACEBOOK_PAGE_NAME to the display name before running the seed script.
 */
export async function seedFacebookPages(prisma: PrismaClient) {
  console.info('Seeding Facebook pages...');

  const metaPageId = process.env.SEED_FACEBOOK_PAGE_ID?.trim();
  const name = process.env.SEED_FACEBOOK_PAGE_NAME?.trim();

  if (!metaPageId || !name) {
    console.info(
      'Skipping Facebook page seed: set SEED_FACEBOOK_PAGE_ID and SEED_FACEBOOK_PAGE_NAME to seed a page.\n',
    );
    return;
  }

  try {
    const page = await prisma.facebookPage.upsert({
      where: { metaPageId, merchantId: null },
      update: { name, connectionStatus: 'APPROVED', isActive: true },
      create: { metaPageId, name, connectionStatus: 'APPROVED', isActive: true },
    });

    console.table([
      {
        id: page.id,
        metaPageId: page.metaPageId,
        name: page.name,
        isActive: page.isActive,
      },
    ]);
    console.info('Facebook pages seeded successfully.\n');
  } catch (error) {
    console.error('Failed while seeding Facebook pages:', error);
    throw error;
  }
}
