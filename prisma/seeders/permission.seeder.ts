import { PrismaClient } from '../../src/generated/prisma/client.js';

const permissions = [
  // ─── Members ──────────────────────────────────────────────────────────────
  {
    name: 'View Members',
    slug: 'member.view',
    description: 'View all members details',
  },
  {
    name: 'Add Members',
    slug: 'member.add',
    description: 'Add new member to team',
  },
  {
    name: 'Update Members',
    slug: 'member.update',
    description: 'Allow to update member profile',
  },
  {
    name: 'Member Activation',
    slug: 'member.activation',
    description:
      'Allow user to Activate user account & Deactivate active account.',
  },
  {
    name: 'remove Member',
    slug: 'member.delete',
    description: 'Remove current account from system',
  },

  // ─── Inbox ────────────────────────────────────────────────────────────────
  {
    name: 'View Inbox',
    slug: 'inbox.view',
    description: 'View inbox conversations.',
  },
  {
    name: 'Reply to Inbox',
    slug: 'inbox.reply',
    description: 'Reply to inbox conversations.',
  },

  // ─── Tickets ──────────────────────────────────────────────────────────────
  {
    name: 'View Tickets',
    slug: 'ticket.view',
    description: 'View all tickets features',
  },
  {
    name: 'Request New Ticket',
    slug: 'ticket.add',
    description: 'User able to Request new ticket',
  },
  {
    name: 'Ticket Approval',
    slug: 'ticket.action.approve',
    description: 'Allow user to approve Ticket Request',
  },
  {
    name: 'Ticket Rejection',
    slug: 'ticket.action.reject',
    description: 'Allow user to reject Ticket Request',
  },
  {
    name: 'Ticket Pending',
    slug: 'ticket.action.pending',
    description: 'Allow user to mark Ticket as Pending',
  },

  // ─── Ticket Categories ────────────────────────────────────────────────────
  {
    name: 'Add Ticket Category',
    slug: 'ticket.category.create',
    description: 'Able to add more ticket category',
  },
  {
    name: 'Update Ticket Category',
    slug: 'ticket.category.update',
    description: 'Able to update existing ticket category',
  },
  {
    name: 'Remove Ticket Category ',
    slug: 'ticket.category.delete',
    description: 'Able to remove existing ticket category from system',
  },
  {
    name: 'Ticket Activation',
    slug: 'ticket.category.activation',
    description: 'Allow user to activate & deactivate existing Ticket Category',
  },
];

export async function seedPermissions(prisma: PrismaClient) {
  console.info('\n🌱 Seeding Permissions...\n');

  try {
    for (const permission of permissions) {
      await prisma.permission.upsert({
        where: { slug: permission.slug },
        update: {},
        create: permission,
      });
    }

    // Fetch all permissions from database
    const seededPermissions = await prisma.permission.findMany({
      orderBy: {
        name: 'asc',
      },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
      },
    });

    console.table(seededPermissions);

    console.info(
      `✅ Permission seeding completed. Total: ${seededPermissions.length}\n`,
    );
  } catch (error) {
    console.error('❌ Failed while seeding permissions:', error);
    throw error;
  }
}
