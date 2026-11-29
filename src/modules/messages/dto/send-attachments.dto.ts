import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class SendAttachmentsDto {
  @IsIn(['image', 'file', 'video', 'audio'])
  type: 'image' | 'file' | 'video' | 'audio';

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  text?: string;

  @IsOptional()
  @IsString()
  uploadId?: string;
}
