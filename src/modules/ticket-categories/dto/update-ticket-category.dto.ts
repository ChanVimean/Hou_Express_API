import { PartialType } from '@nestjs/mapped-types';
import { IsBoolean, IsOptional } from 'class-validator';
import { CreateTicketCategoryDto } from './create-ticket-category.dto.js';

export class UpdateTicketCategoryDto extends PartialType(
  CreateTicketCategoryDto,
) {
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
