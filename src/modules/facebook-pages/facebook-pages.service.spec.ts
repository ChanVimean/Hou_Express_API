import { Test, TestingModule } from '@nestjs/testing';
import { FacebookPagesService } from './facebook-pages.service.js';

describe('FacebookPagesService', () => {
  let service: FacebookPagesService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [FacebookPagesService],
    }).compile();

    service = module.get<FacebookPagesService>(FacebookPagesService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
