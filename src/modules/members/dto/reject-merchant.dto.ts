import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';

export class RejectMerchantDto {
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, {
    message: 'Rejection reason is required',
  })
  @MaxLength(500)
  reviewNote: string;
}
