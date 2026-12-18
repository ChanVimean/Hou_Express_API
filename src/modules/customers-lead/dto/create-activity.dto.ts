import { IsString, IsUUID, MaxLength } from 'class-validator';

export class CreateActivityDto {
  @IsUUID()
  customerLeadId: string;

  @IsString()
  @MaxLength(500)
  description: string;
}
