import {
  IsInt,
  IsString,
  IsNumber,
  IsEnum,
  IsOptional,
  IsDateString,
} from 'class-validator';
import { Type } from 'class-transformer';
import { TicketPriority } from '../../../generated/prisma/client.js';

export class CreateTicketDto {
  @Type(() => Number)
  @IsInt()
  categoryId: number;

  @IsString()
  description: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  estimateAmount: number;

  @IsEnum(TicketPriority)
  @IsOptional()
  priority?: TicketPriority;

  @IsDateString()
  deadline: string;

  @IsString()
  requestedBy: string;
}
