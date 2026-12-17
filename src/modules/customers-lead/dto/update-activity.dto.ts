import { IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdateActivityDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;
}
