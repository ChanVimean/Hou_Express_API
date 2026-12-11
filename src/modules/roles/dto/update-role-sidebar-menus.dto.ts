import { ArrayUnique, IsArray, IsDefined, IsUUID } from 'class-validator';

export class UpdateRoleSidebarMenusDto {
  @IsDefined()
  @IsArray()
  @ArrayUnique()
  @IsUUID('4', { each: true })
  menuIds: string[];
}
