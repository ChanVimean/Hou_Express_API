import { Module } from '@nestjs/common';
import { FacebookPageCredentialService } from './facebook-page-credential.service.js';

@Module({
  providers: [FacebookPageCredentialService],
  exports: [FacebookPageCredentialService],
})
export class FacebookPageCredentialsModule {}
