import { Test, TestingModule } from '@nestjs/testing';
import { FacebookProfileService } from './facebook-profile.service.js';

describe('FacebookProfileService', () => {
  let service: FacebookProfileService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [FacebookProfileService],
    }).compile();

    service = module.get<FacebookProfileService>(FacebookProfileService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
