import {
  DisabledAutomationDeliveryAdapter,
  TestAutomationDeliveryAdapter,
} from './automation-execution.service.js';

describe('automation delivery adapters', () => {
  it('simulates a confirmed delivery without making a Messenger request', async () => {
    const adapter = new TestAutomationDeliveryAdapter();
    await expect(
      adapter.deliver({
        pageId: 'page-a',
        conversationId: 'conversation-a',
        executionId: 17n,
        stepKey: 'welcome',
        payload: { type: 'text', text: 'Hello' },
      }),
    ).resolves.toEqual({
      kind: 'sent',
      providerMessageId: 'test-delivery:17:welcome',
    });
  });

  it('refuses delivery in the application until a real adapter is explicitly implemented', async () => {
    await expect(
      new DisabledAutomationDeliveryAdapter().deliver(),
    ).resolves.toEqual({
      kind: 'not_sent_permanent',
      code: 'LIVE_DELIVERY_NOT_CONFIGURED',
    });
  });
});
