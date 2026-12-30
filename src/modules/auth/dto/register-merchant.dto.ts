import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { RegisterDto } from './register.dto.js';

export class RegisterMerchantDto extends RegisterDto {
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(150)
  businessName: string;

  @IsInt()
  @IsPositive()
  businessTypeId: number;

  @IsOptional()
  @IsString()
  @Matches(/\S/)
  @MaxLength(500)
  otherBusinessType?: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(255)
  businessLocation: string;
}
