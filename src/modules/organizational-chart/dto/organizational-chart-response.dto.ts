export class OrganizationalChartMemberDto {
  id: string;
  name: string;
  profile: string | null;

  role: {
    id: string;
    name: string;
  };
}
