import { IsEnum, IsOptional, IsUrl, ValidateIf } from 'class-validator';
import {
  AppearanceArea,
  AppearanceDisplayMode,
  AppearancePage,
} from '../../../generated/prisma/enums.js';

export class SavePageAppearanceDto {
  @IsEnum(AppearancePage)
  page: AppearancePage;

  @IsEnum(AppearanceArea)
  area: AppearanceArea;

  @IsOptional()
  @IsEnum(AppearanceDisplayMode)
  displayMode?: AppearanceDisplayMode;

  @ValidateIf((_, value: unknown) => value !== undefined && value !== '')
  @IsUrl({ protocols: ['https'], require_protocol: true })
  redirectUrl?: string;
}
