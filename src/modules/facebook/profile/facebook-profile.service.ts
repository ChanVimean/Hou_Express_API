import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FacebookPageCredentialService } from '../pages/facebook-page-credential.service.js';
type FacebookUserProfile = {
  id: string;
  first_name?: string;
  last_name?: string;
  profile_pic?: string;
};

@Injectable()
export class FacebookProfileService {
  private readonly logger = new Logger(FacebookProfileService.name);

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly pageCredentials?: FacebookPageCredentialService,
  ) {}

  async getUserProfile(psid: string, metaPageId?: string): Promise<FacebookUserProfile | null> {
    const version = this.config.getOrThrow<string>('FACEBOOK_GRAPH_VERSION');
    const token = metaPageId && this.pageCredentials
      ? await this.pageCredentials.resolve(metaPageId)
      : this.config.getOrThrow<string>('META_PAGE_ACCESS_TOKEN');

    const url = new URL(
      `https://graph.facebook.com/${version}/${encodeURIComponent(psid)}`,
    );

    url.searchParams.set('fields', 'first_name,last_name,profile_pic');

    try {
      const response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(5000),
      });
      const body = await response.json();
      if (!response.ok) {
        this.logger.warn(
          `Facebook profile error: ${body.error?.message ?? response.status}`,
        );

        return null;
      }
      this.logger.log(
        `Customer profile retrieved. Picture available: ${Boolean(body.profile_pic)}`,
      );

      return body as FacebookUserProfile;
    } catch {
      this.logger.warn('Unable to retrieve customer profile');

      return null;
    }
  }
}
