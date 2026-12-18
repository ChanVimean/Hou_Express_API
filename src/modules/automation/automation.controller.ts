import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AutomationPermissions } from '../../common/constants/permission.constants.js';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator.js';
import { PermissionsGuard } from '../../common/guards/permissions.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { AutomationPagesService } from './automation-pages.service.js';
import { AutomationTemplatesService } from './automation-templates.service.js';
import {
  AutomationActivationDto,
  AutomationFlowParams,
  AutomationListQuery,
  AutomationPageQuery,
  AutomationPageParams,
  AutomationRevisionDto,
  AutomationTemplateParams,
  AutomationTemplateListQuery,
  AutomationVersionParams,
  CopyTemplateDto,
  CreateFlowDto,
  CreateTemplateDto,
  RenameFlowDto,
  SaveDraftDto,
  SaveTriggersDto,
  UpdateAutomationSettingsDto,
  UpdateTemplateDto,
} from './dto/automation.dto.js';

type AuthenticatedUser = { userId: string };

@Controller('facebook-pages/:pageId/automation')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AutomationPagesController {
  constructor(private readonly automation: AutomationPagesService) {}

  @Get('settings')
  @RequirePermissions(AutomationPermissions.view)
  getSettings(
    @Param() params: AutomationPageParams,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.getSettings(params.pageId, user.userId);
  }

  @Patch('settings')
  @RequirePermissions(AutomationPermissions.settings)
  updateSettings(
    @Param() params: AutomationPageParams,
    @Body() input: UpdateAutomationSettingsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.updateSettings(params.pageId, user.userId, input);
  }

  @Get('runtime-readiness')
  @RequirePermissions(AutomationPermissions.view)
  runtimeReadiness(
    @Param() params: AutomationPageParams,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.runtimeReadiness(params.pageId, user.userId);
  }

  @Get('flows')
  @RequirePermissions(AutomationPermissions.view)
  listFlows(
    @Param() params: AutomationPageParams,
    @Query() query: AutomationListQuery,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.listFlows(params.pageId, user.userId, query);
  }

  @Get('flows/archived')
  @RequirePermissions(AutomationPermissions.view)
  listArchivedFlows(
    @Param() params: AutomationPageParams,
    @Query() query: AutomationListQuery,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.listFlows(params.pageId, user.userId, query, true);
  }

  @Post('flows')
  @RequirePermissions(AutomationPermissions.create)
  createFlow(
    @Param() params: AutomationPageParams,
    @Body() input: CreateFlowDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.createFlow(params.pageId, user.userId, input);
  }

  @Get('flows/:flowId')
  @RequirePermissions(AutomationPermissions.view)
  getFlow(
    @Param() params: AutomationFlowParams,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.getFlow(params.pageId, params.flowId, user.userId);
  }

  @Patch('flows/:flowId')
  @RequirePermissions(AutomationPermissions.update)
  renameFlow(
    @Param() params: AutomationFlowParams,
    @Body() input: RenameFlowDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.renameFlow(
      params.pageId,
      params.flowId,
      user.userId,
      input,
    );
  }

  @Put('flows/:flowId/draft')
  @RequirePermissions(AutomationPermissions.update)
  saveDraft(
    @Param() params: AutomationFlowParams,
    @Body() input: SaveDraftDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.saveDraft(
      params.pageId,
      params.flowId,
      user.userId,
      input,
    );
  }

  @Put('flows/:flowId/draft/triggers')
  @RequirePermissions(AutomationPermissions.update)
  saveTriggers(
    @Param() params: AutomationFlowParams,
    @Body() input: SaveTriggersDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.saveTriggers(
      params.pageId,
      params.flowId,
      user.userId,
      input,
    );
  }

  @Post('flows/:flowId/validate')
  @RequirePermissions(AutomationPermissions.view)
  @HttpCode(200)
  validateFlow(
    @Param() params: AutomationFlowParams,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.validateFlow(
      params.pageId,
      params.flowId,
      user.userId,
    );
  }

  @Post('flows/:flowId/publish')
  @RequirePermissions(AutomationPermissions.publish)
  publishFlow(
    @Param() params: AutomationFlowParams,
    @Body() input: AutomationRevisionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.publishFlow(
      params.pageId,
      params.flowId,
      user.userId,
      input.revision,
    );
  }

  @Patch('flows/:flowId/activation')
  @RequirePermissions(AutomationPermissions.activate)
  setActivation(
    @Param() params: AutomationFlowParams,
    @Body() input: AutomationActivationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.setActivation(
      params.pageId,
      params.flowId,
      user.userId,
      input.active,
    );
  }

  @Get('flows/:flowId/versions')
  @RequirePermissions(AutomationPermissions.view)
  listVersions(
    @Param() params: AutomationFlowParams,
    @Query() query: AutomationPageQuery,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.listVersions(
      params.pageId,
      params.flowId,
      user.userId,
      query,
    );
  }

  @Get('flows/:flowId/versions/:versionNo')
  @RequirePermissions(AutomationPermissions.view)
  getVersion(
    @Param() params: AutomationVersionParams,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.getVersion(
      params.pageId,
      params.flowId,
      user.userId,
      params.versionNo,
    );
  }

  @Patch('flows/:flowId/restore')
  @RequirePermissions(AutomationPermissions.delete)
  restoreFlow(
    @Param() params: AutomationFlowParams,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.restoreFlow(params.pageId, params.flowId, user.userId);
  }

  @Delete('flows/:flowId')
  @RequirePermissions(AutomationPermissions.delete)
  @HttpCode(204)
  archiveFlow(
    @Param() params: AutomationFlowParams,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.archiveFlow(
      params.pageId,
      params.flowId,
      user.userId,
    );
  }
}

@Controller('automation/templates')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AutomationTemplatesController {
  constructor(private readonly templates: AutomationTemplatesService) {}

  @Get()
  @RequirePermissions(AutomationPermissions.templateView)
  list(
    @Query() query: AutomationTemplateListQuery,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.templates.list(user.userId, query);
  }

  @Post()
  @RequirePermissions(AutomationPermissions.templateCreate)
  create(
    @Body() input: CreateTemplateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.templates.create(user.userId, input);
  }

  @Get(':templateId')
  @RequirePermissions(AutomationPermissions.templateView)
  get(
    @Param() params: AutomationTemplateParams,
    @Query() { pageId }: AutomationPageParams,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.templates.get(params.templateId, user.userId, pageId);
  }

  @Patch(':templateId')
  @RequirePermissions(AutomationPermissions.templateUpdate)
  update(
    @Param() params: AutomationTemplateParams,
    @Query() { pageId }: AutomationPageParams,
    @Body() input: UpdateTemplateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.templates.update(params.templateId, user.userId, pageId, input);
  }

  @Delete(':templateId')
  @RequirePermissions(AutomationPermissions.templateDelete)
  @HttpCode(204)
  archive(
    @Param() params: AutomationTemplateParams,
    @Query() { pageId }: AutomationPageParams,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.templates.archive(params.templateId, user.userId, pageId);
  }

  @Post(':templateId/copy')
  @RequirePermissions(AutomationPermissions.templateCopy)
  copy(
    @Param() params: AutomationTemplateParams,
    @Body() input: CopyTemplateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.templates.copy(params.templateId, user.userId, input);
  }
}
