import { Test, TestingModule } from '@nestjs/testing';
import { FacebookPagesController } from './facebook-pages.controller.js';

describe('FacebookPagesController', () => {
  let controller: FacebookPagesController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [FacebookPagesController],
    }).compile();

    controller = module.get<FacebookPagesController>(FacebookPagesController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
