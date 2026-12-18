import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsObject,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

const idPattern = /^[\w-]{1,191}$/;
const templateKeyPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const optional = ValidateIf((_, value) => value !== undefined);
const optionalNullable = ValidateIf(
  (_, value) => value !== undefined && value !== null,
);
const trim = Transform(({ value }) =>
  typeof value === 'string' ? value.trim() : value,
);
const queryInteger = Transform(({ value }) =>
  typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value,
);

export class AutomationPageParams {
  @Matches(idPattern)
  pageId!: string;
}

export class AutomationFlowParams extends AutomationPageParams {
  @Matches(idPattern)
  flowId!: string;
}

export class AutomationTemplateParams {
  @Matches(idPattern)
  templateId!: string;
}

export class AutomationPageQuery {
  @queryInteger
  @IsInt()
  @Min(1)
  @Max(10000)
  page = 1;

  @queryInteger
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;
}

export class AutomationListQuery extends AutomationPageQuery {
  @optional
  @trim
  @IsString()
  @MaxLength(150)
  search?: string;
}

export class AutomationTemplateListQuery extends AutomationListQuery {
  @Matches(idPattern)
  pageId!: string;
}

export class AutomationVersionParams extends AutomationFlowParams {
  @queryInteger
  @IsInt()
  @Min(1)
  @Max(4294967295)
  versionNo!: number;
}

export class AutomationActivationDto {
  @IsBoolean()
  active!: boolean;
}

export class AutomationRevisionDto {
  @IsInt()
  @Min(1)
  @Max(4294967294)
  revision!: number;
}

export class CreateFlowDto {
  @trim
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  name!: string;
}

export class RenameFlowDto extends AutomationRevisionDto {
  @trim
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  name!: string;
}

export class SaveTriggersDto extends AutomationRevisionDto {
  @IsArray()
  @ArrayMaxSize(100)
  triggers!: unknown[];
}

export class SaveDraftDto extends SaveTriggersDto {
  @IsObject()
  graph!: Record<string, unknown>;
}

export class UpdateAutomationSettingsDto {
  @optional
  @IsBoolean()
  agentWelcomeEnabled?: boolean;

  @optional
  @trim
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  @Matches(/^(?:[^{}]|\{\{(?:agent_name|page_name)\}\})+$/u)
  agentWelcomeMessageTemplate?: string;

  @optional
  @IsBoolean()
  enabled?: boolean;

  @optional
  @IsBoolean()
  paused?: boolean;

  @optionalNullable
  @Matches(idPattern)
  defaultFlowId?: string | null;
}

export class CreateTemplateDto extends CreateFlowDto {
  @Matches(idPattern)
  pageId!: string;

  @optional
  @Matches(idPattern)
  sourcePageId?: string;

  @optional
  @trim
  @Matches(templateKeyPattern)
  @MaxLength(120)
  key?: string;

  @optionalNullable
  @trim
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @IsObject()
  graph!: Record<string, unknown>;

  @IsArray()
  @ArrayMaxSize(100)
  triggers!: unknown[];
}

export class UpdateTemplateDto extends AutomationRevisionDto {
  @optional
  @trim
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  name?: string;

  @optionalNullable
  @trim
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @optional
  @IsObject()
  graph?: Record<string, unknown>;

  @optional
  @IsArray()
  @ArrayMaxSize(100)
  triggers?: unknown[];
}

export class CopyTemplateDto extends AutomationPageParams {
  @optional
  @trim
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  name?: string;
}
