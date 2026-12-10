import { ArrayUnique, IsArray, IsDefined, IsUUID } from 'class-validator';

export class UpdateRolePermissionsDto {
  @IsDefined()
  @IsArray()
  @ArrayUnique()
  @IsUUID('4', { each: true })
  permissionIds: string[];
}
