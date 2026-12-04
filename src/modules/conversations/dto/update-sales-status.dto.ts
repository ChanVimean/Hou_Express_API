import { IsEnum } from 'class-validator';
import { SalesStatus } from '../../../generated/prisma/enums.js';

export class UpdateSalesStatusDto {
  @IsEnum(SalesStatus)
  salesStatus: SalesStatus;
}
