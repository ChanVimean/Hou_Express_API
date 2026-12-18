
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateCustomerLeadDto {
  @IsString()
  @MaxLength(150)
  shopName: string;

  @IsString()
  @MaxLength(20)
  phone: string;

  @IsString()
  @MaxLength(100)
  area: string;

  @IsString()
  @MaxLength(100)
  productType: string;

  @IsInt()
  @Min(0)
  @Max(1000000)
  estimatedDailyParcels: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  currentCourier?: string;

  @IsOptional()
  @IsUUID()
  responsibleSalespersonId?: string;
}
