import { PrismaClient } from '../../src/generated/prisma/client.js';

export const categories = [
  { name: 'IT Support', isActive: true },
  { name: 'Facility Maintenance', isActive: true },
  { name: 'Office Supplies', isActive: true },
  { name: 'Equipment Request', isActive: true },
];

export async function seedTicketCategories(prisma: PrismaClient) {
  for (const cat of categories) {
    const existing = await prisma.ticketCategory.findUnique({
      where: { name: cat.name },
    });

    if (existing) continue;

    await prisma.ticketCategory.create({
      data: cat,
    });
  }
}
