import { AutomationPermissions } from '../../common/constants/permission.constants.js';
import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { validateDraft } from './automation-draft.js';
import {
  addsAutomationMedia,
  assertAutomationMedia,
  copyAutomationMedia,
} from './automation-media.service.js';
import {
  requireAutomationPage,
  withAutomationPage,
} from './automation-page-access.js';
import type {
  AutomationTemplateListQuery,
  CopyTemplateDto,
  CreateTemplateDto,
  UpdateTemplateDto,
} from './dto/automation.dto.js';

const templateKeyLimit = 120;
const ownerForPage = (page: { merchantId: string | null }) =>
  page.merchantId === null ? 'company' : 'merchant:' + page.merchantId;

async function pageOwnership(tx: Prisma.TransactionClient, pageId: string) {
  return tx.facebookPage.findUniqueOrThrow({
    where: { id: pageId },
    select: { id: true, merchantId: true },
  });
}

function templateKeyBase(name: string) {
  return (
    name
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+/, '')
      .slice(0, templateKeyLimit)
      .replace(/-+$/, '') || 'template'
  );
}

const templateSummary = {
  id: true,
  key: true,
  name: true,
  description: true,
  sourcePageId: true,
  formatVersion: true,
  revision: true,
  createdAt: true,
  updatedAt: true,
} as const;

async function activeTemplate(
  db: Pick<Prisma.TransactionClient, 'automationTemplate'>,
  templateId: string,
  ownerKey: string,
) {
  const template = await db.automationTemplate.findFirst({
    where: { id: templateId, ownerKey, archivedAt: null },
    omit: { ownerKey: true },
  });
  if (!template) throw new NotFoundException('Automation template not found');
  return template;
}

@Injectable()
export class AutomationTemplatesService {
  constructor(private readonly prisma: PrismaService) {}

  list(userId: string, query: AutomationTemplateListQuery) {
    return withAutomationPage(
      this.prisma,
      query.pageId,
      userId,
      AutomationPermissions.templateView,
      'read',
      async (tx) => {
        const { page, limit, search } = query;
        const where = {
          ownerKey: ownerForPage(await pageOwnership(tx, query.pageId)),
          archivedAt: null,
          ...(search
            ? {
                OR: [
                  { name: { contains: search } },
                  { key: { contains: search } },
                ],
              }
            : {}),
        };
        const data = await tx.automationTemplate.findMany({
          where,
          select: templateSummary,
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
          skip: (page - 1) * limit,
          take: limit,
        });
        return {
          data,
          page,
          limit,
          total: await tx.automationTemplate.count({ where }),
        };
      },
    );
  }

  get(templateId: string, userId: string, pageId: string) {
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.templateView,
      'read',
      async (tx) => {
        return activeTemplate(
          tx,
          templateId,
          ownerForPage(await pageOwnership(tx, pageId)),
        );
      },
    );
  }

  create(userId: string, input: CreateTemplateDto) {
    return withAutomationPage(
      this.prisma,
      input.pageId,
      userId,
      AutomationPermissions.templateCreate,
      'read',
      async (tx, actor) => {
        const ownerKey = ownerForPage(await pageOwnership(tx, input.pageId));
        let sourcePageId: string | null = null;
        if (input.sourcePageId !== undefined) {
          await tx.$queryRaw`SELECT id FROM facebook_pages WHERE id = ${input.sourcePageId} LOCK IN SHARE MODE`;
          const source = await requireAutomationPage(
            tx,
            input.sourcePageId,
            actor,
          );
          if (ownerForPage(source) !== ownerKey)
            throw new NotFoundException('Source Page not found');
          sourcePageId = (await pageOwnership(tx, input.sourcePageId)).id;
        }
        return this.createRecord(tx, userId, input, sourcePageId, ownerKey);
      },
    );
  }

  private async createRecord(
    db: Pick<
      Prisma.TransactionClient,
      'automationTemplate' | 'automationMedia'
    >,
    userId: string,
    input: CreateTemplateDto,
    sourcePageId: string | null,
    ownerKey: string,
  ) {
    const draft = validateDraft(input.graph, input.triggers);
    await assertAutomationMedia(db, draft.graph, sourcePageId);
    const base = templateKeyBase(input.name);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const suffix = attempt === 0 ? '' : `-${randomBytes(8).toString('hex')}`;
      const stem = base
        .slice(0, templateKeyLimit - suffix.length)
        .replace(/-+$/, '');
      try {
        return await db.automationTemplate.create({
          omit: { ownerKey: true },
          data: {
            key: input.key ?? `${stem}${suffix}`,
            name: input.name,
            description: input.description ?? null,
            sourcePageId,
            ownerKey,
            ...draft,
            createdById: userId,
            updatedById: userId,
          },
        });
      } catch (error) {
        if (
          !(error instanceof Prisma.PrismaClientKnownRequestError) ||
          error.code !== 'P2002'
        ) {
          throw error;
        }
        if (input.key !== undefined) {
          throw new ConflictException('Automation template key already exists');
        }
        // The unique index arbitrates concurrent creates and reserves archived keys.
      }
    }
    throw new ConflictException(
      'Could not generate a unique template key. Try again.',
    );
  }

  update(
    templateId: string,
    userId: string,
    pageId: string,
    input: UpdateTemplateDto,
  ) {
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.templateUpdate,
      'read',
      async (tx, actor) => {
        const ownerKey = ownerForPage(await pageOwnership(tx, pageId));
        const template = await activeTemplate(tx, templateId, ownerKey);
        if (template.revision !== input.revision) {
          throw new ConflictException({
            message: 'Template revision conflict',
            currentRevision: template.revision,
          });
        }
        if (
          input.name === undefined &&
          input.description === undefined &&
          input.graph === undefined &&
          input.triggers === undefined
        )
          throw new BadRequestException('Provide at least one template field');
        const draft = validateDraft(
          input.graph ?? template.graph,
          input.triggers ?? template.triggers,
        );
        if (input.graph !== undefined) {
          const previous = template.graph as Prisma.InputJsonValue;
          if (
            template.sourcePageId &&
            addsAutomationMedia(draft.graph, previous)
          ) {
            const source = await requireAutomationPage(
              tx,
              template.sourcePageId,
              actor,
            );
            if (ownerForPage(source) !== ownerKey)
              throw new NotFoundException('Source Page not found');
          }
          await assertAutomationMedia(
            tx,
            draft.graph,
            template.sourcePageId,
            previous,
          );
        }
        const result = await tx.automationTemplate.updateMany({
          where: {
            id: templateId,
            ownerKey,
            archivedAt: null,
            revision: input.revision,
          },
          data: {
            ...draft,
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.description === undefined
              ? {}
              : { description: input.description }),
            updatedById: userId,
            revision: { increment: 1 },
          },
        });
        const current = await activeTemplate(tx, templateId, ownerKey);
        if (!result.count) {
          throw new ConflictException({
            message: 'Template revision conflict',
            currentRevision: current.revision,
          });
        }
        return current;
      },
    );
  }

  archive(templateId: string, userId: string, pageId: string) {
    return withAutomationPage(
      this.prisma,
      pageId,
      userId,
      AutomationPermissions.templateDelete,
      'read',
      async (tx) => {
        const ownerKey = ownerForPage(await pageOwnership(tx, pageId));
        const result = await tx.automationTemplate.updateMany({
          where: { id: templateId, ownerKey, archivedAt: null },
          data: {
            archivedAt: new Date(),
            revision: { increment: 1 },
            updatedById: userId,
          },
        });
        if (!result.count)
          throw new NotFoundException('Automation template not found');
      },
    );
  }

  copy(templateId: string, userId: string, input: CopyTemplateDto) {
    return withAutomationPage(
      this.prisma,
      input.pageId,
      userId,
      AutomationPermissions.templateCopy,
      'write',
      async (tx) => {
        const target = await pageOwnership(tx, input.pageId);
        const ownerKey = ownerForPage(target);
        await tx.$queryRaw`SELECT id FROM automation_templates WHERE id = ${templateId} AND ownerKey = ${ownerKey} LOCK IN SHARE MODE`;
        const template = await activeTemplate(tx, templateId, ownerKey);
        if (template.sourcePageId === target.id) {
          throw new ConflictException({
            message: 'This template cannot be copied back to its source Page',
            code: 'TEMPLATE_SOURCE_PAGE_RESTRICTED',
          });
        }
        const draft = validateDraft(template.graph, template.triggers);
        const graph = await copyAutomationMedia(tx, draft.graph, target.id);
        return tx.automationFlow.create({
          data: {
            pageId: target.id,
            name: input.name ?? template.name,
            draftGraph: graph,
            draftTriggers: draft.triggers,
            draftFormatVersion: template.formatVersion,
            sourceTemplateId: template.id,
            sourceTemplateRevision: template.revision,
            createdById: userId,
            updatedById: userId,
          },
        });
      },
    );
  }
}
