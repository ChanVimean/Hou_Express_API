export class Role {
  id: string;
  name: string;
  description: string | null;
  totalMembers: number;
  totalPermissions: number;
  createdAt: Date;
  updatedAt: Date | null;
}
