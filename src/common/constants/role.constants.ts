export const UserRoles = {
  MERCHANT: 'MERCHANT',
  CEO: 'CEO',
  DEPARTMENT_MANAGER: 'DEPARTMENT_MANAGER',
  SUPERVISOR: 'SUPERVISOR',
  STAFF: 'STAFF',
  ADMIN: 'ADMIN',
  VISITOR: 'VISITOR',
} as const;

export type Role = (typeof UserRoles)[keyof typeof UserRoles];
