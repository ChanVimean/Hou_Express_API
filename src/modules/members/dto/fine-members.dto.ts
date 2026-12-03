import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class FindMembersDto {
  // Pagination
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 10;

  // Global search: name, email, phone, role
  @IsOptional()
  @IsString()
  search?: string;

  // Individual filters
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  email?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  // Role name, e.g. Admin, Member, Dispatcher
  @IsOptional()
  @IsString()
  role?: string;

  // 1 = active, 0 = inactive
  @IsOptional()
  @Type(() => Number)
  @IsIn([0, 1])
  status?: number;
}
