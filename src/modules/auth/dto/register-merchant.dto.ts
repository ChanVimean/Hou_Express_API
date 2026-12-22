import {
  IsEmail,
  IsNotEmpty,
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

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(100)
  businessType: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(20)
  businessPhone: string;

  @IsEmail()
  @IsNotEmpty()
  @MaxLength(100)
  businessEmail: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(255)
  businessLocation: string;
}
