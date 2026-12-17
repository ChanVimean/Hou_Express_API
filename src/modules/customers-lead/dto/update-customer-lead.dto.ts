import { PartialType } from '@nestjs/mapped-types';
import { IsEnum, IsOptional } from 'class-validator';
import { CustomerLeadStatus } from '../../../generated/prisma/client.js';
import { CreateCustomerLeadDto } from './create-customer-lead.dto.js';

export class UpdateCustomerLeadDto extends PartialType(CreateCustomerLeadDto) {
  @IsOptional()
  @IsEnum(CustomerLeadStatus)
  status?: CustomerLeadStatus;
}
