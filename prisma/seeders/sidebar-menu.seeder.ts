import { PrismaClient } from '../../src/generated/prisma/client.js';

const sidebarGroups = [
  {
    key: 'overview',
    label: 'OVERVIEW',
    sortOrder: 1,
    items: [{ key: 'dashboard', label: 'Dashboard', sortOrder: 1 }],
  },
  {
    key: 'communication',
    label: 'COMMUNICATION',
    sortOrder: 2,
    items: [
      { key: 'contact', label: 'Contact', sortOrder: 1 },
      { key: 'inbox', label: 'Inbox', sortOrder: 2 },
      { key: 'inbox-mine', label: 'Mine', sortOrder: 3 },
      { key: 'inbox-unassigned', label: 'Unassigned', sortOrder: 4 },
    ],
  },
  {
    key: 'automation',
    label: 'AUTOMATION',
    sortOrder: 3,
    items: [
      { key: 'comment-automation', label: 'Comment Automation', sortOrder: 1 },
      { key: 'messenger-flows', label: 'Messenger Flows', sortOrder: 2 },
    ],
  },
  {
    key: 'ticket-management',
    label: 'TICKET MANAGEMENT',
    sortOrder: 4,
    items: [
      { key: 'tickets', label: 'Tickets', sortOrder: 1 },
      { key: 'ticket-categories', label: 'Ticket Categories', sortOrder: 2 },
    ],
  },
  {
    key: 'customer-lead-records',
    label: 'CUSTOMER & LEAD RECORDS',
    sortOrder: 5,
    items: [
      {
        key: 'lead-request-tracking',
        label: 'Lead & Request Tracking',
        sortOrder: 1,
      },
      { key: 'customer-profile', label: 'Customer Profile', sortOrder: 2 },
      { key: 'parcel-information', label: 'Parcel Information', sortOrder: 3 },
      { key: 'sales-assignment', label: 'Sales Assignment', sortOrder: 4 },
    ],
  },
  {
    key: 'users-team-members',
    label: 'USERS & TEAM MEMBERS',
    sortOrder: 6,
    items: [
      { key: 'members', label: 'Members', sortOrder: 1 },
      { key: 'role-management', label: 'Role Management', sortOrder: 2 },
    ],
  },
  {
    key: 'follow-up-workflow',
    label: 'FOLLOW-UP WORKFLOW',
    sortOrder: 7,
    items: [{ key: 'work-flow', label: 'Work Flow', sortOrder: 1 }],
  },
  {
    key: 'sales-pipeline',
    label: 'SALES PIPELINE',
    sortOrder: 8,
    items: [{ key: 'sale-pipeline', label: 'Sale Pipeline', sortOrder: 1 }],
  },
  {
    key: 'report-center',
    label: 'REPORT CENTER',
    sortOrder: 9,
    items: [
      { key: 'qualified-leads', label: 'Qualified Leads', sortOrder: 1 },
      {
        key: 'unanswered-inquiries',
        label: 'Unanswered Inquiries',
        sortOrder: 2,
      },
      {
        key: 'due-overdue-follow-ups',
        label: 'Due/Overdue Follow-Ups',
        sortOrder: 3,
      },
      { key: 'sales-funnel', label: 'Sales Funnel', sortOrder: 4 },
      {
        key: 'parcels-delivery-revenue',
        label: 'Parcels & Delivery Revenue',
        sortOrder: 5,
      },
    ],
  },
  {
    key: 'facebook',
    label: 'FACEBOOK',
    sortOrder: 10,
    items: [{ key: 'facebook-pages', label: 'Facebook Pages', sortOrder: 1 }],
  },
  {
    key: 'access-reliability',
    label: 'ACCESS & RELIABILITY',
    sortOrder: 11,
    items: [
      { key: 'assigned-customers', label: 'Assigned Customers', sortOrder: 1 },
      { key: 'team-overview', label: 'Team Overview', sortOrder: 2 },
      { key: 'access-overview', label: 'Access Overview', sortOrder: 3 },
      { key: 'activity-history', label: 'Activity History', sortOrder: 4 },
      { key: 'alerts-duplicates', label: 'Alerts & Duplicates', sortOrder: 5 },
    ],
  },
  {
    key: 'settings',
    label: 'SETTING SIDEBAR',
    sortOrder: 10,
    items: [
      {
        key: 'company-information',
        label: 'Company Information',
        sortOrder: 1,
      },
      {
        key: 'page-appearance',
        label: 'Page Appearance',
        sortOrder: 2,
      },
    ],
  },
];

export async function seedSidebarMenus(prisma: PrismaClient) {
  console.info('\n🌱 Seeding Sidebar Menus...\n');

  try {
    for (const group of sidebarGroups) {
      // Create or update parent section
      const parent = await prisma.sideBarMenu.upsert({
        where: { key: group.key },
        update: {
          label: group.label,
          sortOrder: group.sortOrder,
          parentId: null,
          isActive: true,
        },
        create: {
          key: group.key,
          label: group.label,
          sortOrder: group.sortOrder,
          isActive: true,
        },
      });

      // Create or update clickable child menus
      for (const item of group.items) {
        await prisma.sideBarMenu.upsert({
          where: { key: item.key },
          update: {
            label: item.label,
            parentId: parent.id,
            sortOrder: item.sortOrder,
            isActive: true,
          },
          create: {
            key: item.key,
            label: item.label,
            parentId: parent.id,
            sortOrder: item.sortOrder,
            isActive: true,
          },
        });
      }
    }

    const seededMenus = await prisma.sideBarMenu.findMany({
      where: {
        isActive: true,
      },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
      select: {
        id: true,
        key: true,
        label: true,
        parentId: true,
        sortOrder: true,
        isActive: true,
      },
    });

    console.table(
      seededMenus.map((menu) => ({
        ...menu,
        id: `${menu.id.slice(0, 8)}...`,
        parentId: menu.parentId ? `${menu.parentId.slice(0, 8)}...` : null,
      })),
    );

    console.info(
      `✅ Sidebar menu seeding completed. Total: ${seededMenus.length}\n`,
    );
  } catch (error) {
    console.error('❌ Failed while seeding sidebar menus:', error);
    throw error;
  }
}
