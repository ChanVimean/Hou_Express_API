import { MessagesController } from './messages.controller.js';
import { vi } from 'vitest';

describe('MessagesController', () => {
  it('uses the verified JWT user ID rather than accepting an ID in the body', async () => {
    const service = { sendMessage: vi.fn() };
    const controller = new MessagesController(service as never, {} as never, {} as never);
    const dto = { text: 'Hello customer' };

    await controller.sendMessage('conversation-1', dto, {
      userId: 'verified-agent',
    });

    expect(service.sendMessage).toHaveBeenCalledWith(
      'conversation-1',
      dto,
      'verified-agent',
    );
  });
});
