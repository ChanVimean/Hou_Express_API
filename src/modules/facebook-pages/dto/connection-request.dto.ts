import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { PageConnectionStatus } from '../../../generated/prisma/enums.js';

export class ConnectionRequestQueryDto {
  @IsOptional()
  @IsEnum(PageConnectionStatus)
  status?: PageConnectionStatus;
}

export class ReviewConnectionRequestDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
