import { Module } from '@nestjs/common';
import { FacebookPageCredentialsModule } from '../pages/facebook-page-credentials.module.js';
import { FacebookProfileService } from './facebook-profile.service.js';

@Module({
  imports: [FacebookPageCredentialsModule],
  providers: [FacebookProfileService],
  exports: [FacebookProfileService],
})
export class FacebookProfileModule {}
