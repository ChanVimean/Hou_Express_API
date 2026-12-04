import { BadGatewayException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../database/prisma.service.js';
import { decryptPageToken, encryptPageToken } from './facebook-token-crypto.js';

@Injectable()
export class FacebookPageCredentialService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async resolve(metaPageId: string): Promise<string> {
    const page = await this.prisma.facebookPage.findUnique({
      where: { metaPageId },
      select: { pageAccessTokenEncrypted: true, isActive: true },
    });
    if (page && !page.isActive) {
      throw new ServiceUnavailableException('This Facebook Page is not connected');
    }
    if (page?.pageAccessTokenEncrypted && page.isActive) {
      return decryptPageToken(page.pageAccessTokenEncrypted, this.encryptionKey());
    }
    const storedCount = await this.prisma.facebookPage.count({
      where: { pageAccessTokenEncrypted : { not: null } },
    });
    if (storedCount > 0) {
      throw new ServiceUnavailableException('This Facebook Page is not connected');
    }
    const legacy = this.config.get<string>('META_PAGE_ACCESS_TOKEN');
    if (!legacy) {
      throw new ServiceUnavailableException('Facebook Page messaging is not configured');
    }
    return legacy;
  }

  async disconnect(pageId: string) {
    const page = await this.prisma.facebookPage.findUnique({ where: { id: pageId } });
    if (!page) throw new NotFoundException('Facebook Page not found');
    const response = {
      id: page.id,
      metaPageId: page.metaPageId,
      name: page.name,
      isActive: false,
    };
    if (!page.isActive && !page.pageAccessTokenEncrypted) return response;
    if (page.pageAccessTokenEncrypted) {
      const accessToken = decryptPageToken(page.pageAccessTokenEncrypted, this.encryptionKey());
      await this.unsubscribe(page.metaPageId, accessToken);
    }
    await this.prisma.facebookPage.update({
      where: { id: page.id },
      data: { isActive: false, pageAccessTokenEncrypted: null },
    });
    return response;
  }

  async saveConnectedPage(input: { metaPageId: string; name: string; accessToken: string }) {
    const pageAccessTokenEncrypted = encryptPageToken(input.accessToken, this.encryptionKey());
    await this.prisma.facebookPage.upsert({
      where: { metaPageId: input.metaPageId },
      create: {
        metaPageId: input.metaPageId,
        name: input.name,
        isActive: true,
        pageAccessTokenEncrypted,
      },
      update: {
        name: input.name,
        isActive: true,
        pageAccessTokenEncrypted,
      },
    });
  }

  private async unsubscribe(metaPageId: string, accessToken: string) {
    const version = this.config.get<string>('FACEBOOK_GRAPH_VERSION') ?? 'v26.0';
    const response = await fetch(
      `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(metaPageId)}/subscribed_apps`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } },
    );
    const body = await response.json().catch(() => ({})) as { success?: boolean; error?: { code?: number; message?: string } };
    if (response.ok || body.success || body.error?.code === 100) return;
    throw new BadGatewayException('Facebook could not unsubscribe this Page');
  }

  private encryptionKey() {
    const key = this.config.get<string>('FACEBOOK_TOKEN_ENCRYPTION_KEY');
    if (!key) {
      throw new ServiceUnavailableException('FACEBOOK_TOKEN_ENCRYPTION_KEY is not configured');
    }
    return key;
  }
}
