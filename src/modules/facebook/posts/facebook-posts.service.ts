import {
  BadGatewayException, Injectable, Logger, NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../database/prisma.service.js';
import type { FacebookPostsQueryDto } from './dto/facebook-posts-query.dto.js';
import { inboxPageFilter, requirePageActor } from '../pages/facebook-page-access.js';
import { FacebookPageCredentialService } from '../pages/facebook-page-credential.service.js';

type GraphPost = {
  id: string;
  message?: string;
  full_picture?: string;
  permalink_url?: string;
  created_time?: string;
  comments?: { summary?: { total_count?: number } };
};

type GraphPosts = {
  data?: GraphPost[];
  paging?: { next?: string; cursors?: { after?: string } };
  error?: { code?: number; error_subcode?: number; fbtrace_id?: string };
};

const postFields = 'id,message,full_picture,permalink_url,created_time';

@Injectable()
export class FacebookPostsService {
  private readonly logger = new Logger(FacebookPostsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly credentials: FacebookPageCredentialService,
  ) {}

  async findAll(pageId: string, userId: string, query: FacebookPostsQueryDto) {
    const actor = await requirePageActor(this.prisma, userId);
    const page = await this.prisma.facebookPage.findFirst({
      where: { id: pageId, ...inboxPageFilter(actor) },
      select: { metaPageId: true },
    });
    if (!page) throw new NotFoundException('Facebook Page not found');

    const { metaPageId } = page;
    let token: string;
    try {
      token = await this.credentials.resolve(metaPageId, { requireStoredToken: true });
    } catch (error) {
      if (!(error instanceof ServiceUnavailableException)) throw error;
      throw new ServiceUnavailableException('Facebook Page credential unavailable');
    }

    const version = this.config.getOrThrow<string>('FACEBOOK_GRAPH_VERSION');
    const url = new URL(`https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(metaPageId)}/posts`);
    url.searchParams.set('limit', String(query.limit));
    if (query.after) url.searchParams.set('after', query.after);

    const result = await this.readPosts(url, metaPageId, token, true);
    // Never forward Graph paging links, nested comment data or provider errors.
    const text = (value: unknown) => typeof value === 'string' && !value.includes(token) ? value : null;
    const link = (value: unknown) => {
      const raw = text(value);
      return raw && raw.startsWith('https://') && !/[?&]access_token=/i.test(raw) ? raw : null;
    };
    const data = result.data.map(post => {
      const count = post.comments?.summary?.total_count;
      return {
        id: post.id,
        message: text(post.message),
        imageUrl: link(post.full_picture),
        permalink: link(post.permalink_url),
        createdTime: text(post.created_time),
        commentCount: typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : null,
      };
    });
    const after = text(result.paging?.cursors?.after);
    const nextCursor = result.paging?.next && after && /^[A-Za-z0-9_+=/-]{1,4096}$/.test(after) ? after : null;
    return { data, paging: { nextCursor, hasMore: nextCursor !== null } };
  }

  private async readPosts(url: URL, metaPageId: string, token: string, withCounts: boolean): Promise<GraphPosts & { data: GraphPost[] }> {
    url.searchParams.set('fields', withCounts ? postFields + ',comments.limit(0).summary(true)' : postFields);
    let status: number | null = null;
    let body: GraphPosts | undefined;
    try {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
      status = response.status;
      body = await response.json() as GraphPosts;
      const data = body?.data;
      if (response.ok && !body?.error && Array.isArray(data)
        && data.every(post => typeof post?.id === 'string' && post.id && !post.id.includes(token))) {
        return { data, paging: body.paging };
      }
    } catch {
      // Transport errors may contain request details. Only log allowlisted metadata below.
    }

    const error = body?.error;
    const code = Number.isSafeInteger(error?.code) ? error?.code : null;
    const trace = error?.fbtrace_id;
    const retryWithoutCounts = withCounts && (code === 10 || code === 100 || code === 200);
    this.logger.warn({
      event: 'facebook_posts_error', metaPageId, operation: 'list_posts', tokenType: 'Page',
      httpStatus: status, code, retryWithoutCounts,
      error_subcode: Number.isSafeInteger(error?.error_subcode) ? error?.error_subcode : null,
      fbtrace_id: typeof trace === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(trace) && !trace.includes(token) ? trace : null,
      message: code === 190 ? 'Invalid Page authorization' : 'Facebook posts request failed',
    });
    if (retryWithoutCounts) return this.readPosts(url, metaPageId, token, false);
    throw new BadGatewayException(code === 190 ? 'Reconnect this Facebook Page' : 'Unable to retrieve Facebook posts');
  }
}
