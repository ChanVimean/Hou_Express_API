export const FacebookPagePermissions = {
  view: 'facebook_pages.view',
  connect: 'facebook_pages.connect',
  reconnect: 'facebook_pages.reconnect',
  disconnect: 'facebook_pages.disconnect',
  review: 'facebook_pages.review',
  approve: 'facebook_pages.approve',
  reject: 'facebook_pages.reject',
} as const;

export const AutomationPermissions = {
  view: 'automation.view',
  create: 'automation.create',
  update: 'automation.update',
  delete: 'automation.delete',
  publish: 'automation.publish',
  activate: 'automation.activate',
  settings: 'automation.settings',
  templateView: 'automation.templates.view',
  templateCreate: 'automation.templates.create',
  templateUpdate: 'automation.templates.update',
  templateDelete: 'automation.templates.delete',
  templateCopy: 'automation.templates.copy',
} as const;

export const CompanyInformationPermissions = {
  view: 'company-information.view',
  update: 'company-information.update',
} as const;

export const PageAppearancePermissions = {
  view: 'page-appearance.view',
  update: 'page-appearance.update',
  delete: 'page-appearance.delete',
} as const;
