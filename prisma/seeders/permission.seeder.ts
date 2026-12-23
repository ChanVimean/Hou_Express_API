import {
  AutomationPermissions,
  CompanyInformationPermissions,
  FacebookPagePermissions,
  PageAppearancePermissions,
} from '../../src/common/constants/permission.constants.js';
import { PrismaClient } from '../../src/generated/prisma/client.js';

const pagePermissionSlugs = new Set<string>(
  Object.values(FacebookPagePermissions),
);
const automationPermissionSlugs = new Set<string>(
  Object.values(AutomationPermissions),
);

export function seedFacebookPagePermissions(prisma: PrismaClient) {
  return seedInitialPermissions(prisma, pagePermissionSlugs);
}

export function seedAutomationPermissions(prisma: PrismaClient) {
  return seedInitialPermissions(prisma, automationPermissionSlugs);
}

async function seedInitialPermissions(
  prisma: PrismaClient,
  slugs: ReadonlySet<string>,
) {
  await prisma.$transaction(async (tx) => {
    const ceo = await tx.role.findUnique({
      where: { name: 'CEO' },
      select: { id: true },
    });
    if (!ceo) {
      throw new Error(
        'Create the CEO role before assigning initial permissions',
      );
    }
    for (const permission of permissions) {
      if (!slugs.has(permission.slug)) continue;
      // The catalog row and initial grants commit together. Later runs leave grants alone.
      const created = await tx.permission.createMany({
        data: permission,
        skipDuplicates: true,
      });
      if (!created.count) continue;
      const { id } = await tx.permission.findUniqueOrThrow({
        where: { slug: permission.slug },
        select: { id: true },
      });
      await tx.rolePermission.create({
        data: { roleId: ceo.id, permissionId: id },
      });
    }
  });
}

const permissions = [
  // Members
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
    name: 'Remove Member',
    slug: 'member.delete',
    description: 'Remove current account from system',
  },

  // Inbox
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

  // Facebook Pages
  {
    name: 'View Facebook Pages',
    slug: FacebookPagePermissions.view,
    description: 'View Facebook Pages and your own connection requests.',
  },
  {
    name: 'Connect Facebook Pages',
    slug: FacebookPagePermissions.connect,
    description: 'Connect new Facebook Pages.',
  },
  {
    name: 'Reconnect Facebook Pages',
    slug: FacebookPagePermissions.reconnect,
    description: 'Renew connections for existing Facebook Pages.',
  },
  {
    name: 'Disconnect Facebook Pages',
    slug: FacebookPagePermissions.disconnect,
    description: 'Disconnect Facebook Pages the user can manage.',
  },
  {
    name: 'Review Facebook Page Requests',
    slug: FacebookPagePermissions.review,
    description: 'View Merchant Page requests for CEO review.',
  },
  {
    name: 'Approve Facebook Page Requests',
    slug: FacebookPagePermissions.approve,
    description: 'Allow the CEO to approve Merchant Page requests.',
  },
  {
    name: 'Reject Facebook Page Requests',
    slug: FacebookPagePermissions.reject,
    description: 'Allow the CEO to reject Merchant Page requests.',
  },

  // Messenger Automation
  {
    name: 'View Automation Flows',
    slug: AutomationPermissions.view,
    description:
      'View flows, versions, settings, readiness and media previews.',
  },
  {
    name: 'Create Automation Flows',
    slug: AutomationPermissions.create,
    description: 'Create new automation flow drafts.',
  },
  {
    name: 'Update Automation Flows',
    slug: AutomationPermissions.update,
    description: 'Edit drafts, triggers and flow names, and upload media.',
  },
  {
    name: 'Archive Automation Flows',
    slug: AutomationPermissions.delete,
    description: 'Archive existing automation flows.',
  },
  {
    name: 'Publish Automation Flows',
    slug: AutomationPermissions.publish,
    description: 'Publish new flow versions.',
  },
  {
    name: 'Activate Automation Flows',
    slug: AutomationPermissions.activate,
    description: 'Activate or deactivate published flows.',
  },
  {
    name: 'Manage Automation Settings',
    slug: AutomationPermissions.settings,
    description: 'Update Page automation and agent welcome settings.',
  },
  {
    name: 'View Automation Templates',
    slug: AutomationPermissions.templateView,
    description: 'View templates in the Page library.',
  },
  {
    name: 'Create Automation Templates',
    slug: AutomationPermissions.templateCreate,
    description: 'Create templates in the Page library.',
  },
  {
    name: 'Update Automation Templates',
    slug: AutomationPermissions.templateUpdate,
    description: 'Edit existing templates.',
  },
  {
    name: 'Archive Automation Templates',
    slug: AutomationPermissions.templateDelete,
    description: 'Archive existing templates.',
  },
  {
    name: 'Copy Automation Templates',
    slug: AutomationPermissions.templateCopy,
    description: 'Copy a template to another eligible Page of the same owner.',
  },

  // Tickets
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

  // Customer Leads
  {
    name: 'View Customer Leads',
    slug: 'customers-lead.view',
    description: 'View customer lead records',
  },
  {
    name: 'Add Customer Leads',
    slug: 'customers-lead.add',
    description: 'Create new customer leads',
  },
  {
    name: 'Update Customer Leads',
    slug: 'customers-lead.update',
    description: 'Update existing customer leads',
  },
  {
    name: 'Delete Customer Leads',
    slug: 'customers-lead.delete',
    description: 'Delete customer leads',
  },
  {
    name: 'Assign Customer Leads',
    slug: 'customers-lead.assign',
    description: 'Assign customer leads to other salespeople',
  },
  {
    name: 'Add Lead Activities',
    slug: 'customers-lead.activity.add',
    description: 'Add notes and activities to customer leads',
  },

  // Ticket Categories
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
    name: 'Remove Ticket Category',
    slug: 'ticket.category.delete',
    description: 'Able to remove existing ticket category from system',
  },
  {
    name: 'Ticket Activation',
    slug: 'ticket.category.activation',
    description: 'Allow user to activate & deactivate existing Ticket Category',
  },

  // Settings
  // Company Information
  {
    name: 'View Company Information',
    slug: CompanyInformationPermissions.view,
    description: 'View Hou Express company information.',
  },
  {
    name: 'Update Company Information',
    slug: CompanyInformationPermissions.update,
    description: 'Update company information and manage the company logo.',
  },
  // Page Appearance
  {
    name: 'View Page Appearance',
    slug: PageAppearancePermissions.view,
    description: 'View page appearance settings and media.',
  },
  {
    name: 'Update Page Appearance',
    slug: PageAppearancePermissions.update,
    description: 'Upload or replace media and update page appearance settings.',
  },
  {
    name: 'Delete Page Appearance',
    slug: PageAppearancePermissions.delete,
    description: 'Remove page media and restore the default appearance.',
  },
];

export async function seedPermissions(prisma: PrismaClient) {
  console.info('\n🌱 Seeding Permissions...\n');

  try {
    for (const permission of permissions) {
      // These entries are seeded with their initial grants after roles exist.
      if (
        pagePermissionSlugs.has(permission.slug) ||
        automationPermissionSlugs.has(permission.slug)
      )
        continue;
      await prisma.permission.upsert({
        where: { slug: permission.slug },
        update: {},
        create: permission,
      });
    }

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

    console.table(
      seededPermissions.map((permission) => ({
        ...permission,
        id: `${permission.id.slice(0, 8)}...`,
      })),
    );

    console.info(
      `✅ Permission seeding completed. Total: ${seededPermissions.length}\n`,
    );
  } catch (error) {
    console.error('❌ Failed while seeding permissions:', error);
    throw error;
  }
}
