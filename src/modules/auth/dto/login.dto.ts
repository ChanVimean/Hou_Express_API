import {
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class LoginDto {
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, {
    message: 'Username or email is required',
  })
  @MaxLength(100)
  identifier: string;

  @IsString()
  @MinLength(8)
  password: string;
}
