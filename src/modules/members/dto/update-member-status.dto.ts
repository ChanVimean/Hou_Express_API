import { IsInt, IsIn } from 'class-validator';

export class UpdateMemberStatusDto {
  @IsInt()
  @IsIn([0, 1])
  status: 0 | 1;
}