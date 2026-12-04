import { IsDateString, IsInt, IsOptional, Max, Min } from 'class-validator';

export class MessagesQueryDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 100;

  @IsOptional()
  @IsDateString()
  beforeSentAt?: string;

  @IsOptional()
  beforeId?: string;
}
