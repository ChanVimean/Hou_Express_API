import { PrismaClient } from '../../src/generated/prisma/client.js';

export const businessTypes = [
  { name: 'Fashion & Clothing', isOther: false },
  { name: 'Electronics', isOther: false },
  { name: 'Food & Beverage', isOther: false },
  { name: 'Health & Beauty', isOther: false },
  { name: 'Home & Living', isOther: false },
  { name: 'Jewelry & Accessories', isOther: false },
  { name: 'Sports & Outdoors', isOther: false },
  { name: 'Books & Stationery', isOther: false },
  { name: 'Toys & Baby Products', isOther: false },
  { name: 'Automotive', isOther: false },
  { name: 'Other', isOther: true },
];

export async function seedBusinessTypes(prisma: PrismaClient) {
  for (const type of businessTypes) {
    const existing = await prisma.businessType.findUnique({
      where: { name: type.name },
    });

    if (existing) continue;

    await prisma.businessType.create({
      data: {
        ...type,
        isActive: true,
      },
    });
  }
}
