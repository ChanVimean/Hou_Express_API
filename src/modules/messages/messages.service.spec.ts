import { ConfigService } from '@nestjs/config';
import { MessengerAutomationScope } from '../automation/execution/messenger-automation-live.service.js';
import { MessagesService } from './messages.service.js';

describe('MessagesService manual automation handover', () => {
  it('pauses an existing session through human handover while global automation is disabled', async () => {
    const setHumanHandover = vi.fn().mockResolvedValue({ status: 'HUMAN_HANDOVER' });
    const requireManualReply = vi.fn().mockResolvedValue({
      messaging: { messaging_type: 'RESPONSE' },
    });
    const service = new MessagesService(
      {
        conversation: {
          findUnique: vi.fn().mockResolvedValue({ pageId: 'page-db-id' }),
        },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { requireManualReply } as never,
      { setHumanHandover } as never,
      new MessengerAutomationScope(
        new ConfigService({ MESSENGER_AUTOMATION_ENABLED: 'false' }),
        {} as never,
      ),
    );

    const invokeManualMessaging = (
      service as unknown as {
        manualMessaging: (conversationId: string, agentId: string) => Promise<unknown>;
      }
    ).manualMessaging.bind(service);
    await expect(invokeManualMessaging('conversation-1', 'agent-1')).resolves.toEqual({
      messaging_type: 'RESPONSE',
    });
    expect(requireManualReply).toHaveBeenCalledWith('conversation-1', 'agent-1');
    expect(setHumanHandover).toHaveBeenCalledWith(
      'page-db-id',
      'conversation-1',
      true,
    );
  });
});
