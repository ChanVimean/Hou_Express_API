import { vi } from 'vitest';
import { WebhooksService } from './webhooks.service.js';

describe('webhook messaging window anchors', () => {
  it('ignores echoes and preserves each customer event timestamp', async () => {
    const saveIncomingMessage = vi.fn().mockResolvedValue({
      status: 'DUPLICATE',
      conversationId: 'conversation-1',
    });
    const service = new WebhooksService({ getOrThrow: vi.fn() } as never, { saveIncomingMessage } as never);
    const newer = Date.parse('2026-11-29T12:00:00.000Z');
    const older = Date.parse('2026-11-21T12:00:00.000Z');

    await service.handleWebhook({
      object: 'page',
      entry: [{
        id: 'page-1',
        time: newer,
        messaging: [
          { sender: { id: 'customer-1' }, recipient: { id: 'page-1' }, timestamp: newer, message: { mid: 'mid-new', text: 'Where is my parcel?' } },
          { sender: { id: 'page-1' }, recipient: { id: 'customer-1' }, timestamp: newer + 5_000, message: { mid: 'mid-echo', text: 'agent echo', is_echo: true } },
          { sender: { id: 'customer-1' }, recipient: { id: 'page-1' }, timestamp: older, message: { mid: 'mid-old', text: 'earlier question' } },
        ],
      }],
    });

    expect(saveIncomingMessage.mock.calls.map((call) => call[0].metaMessageId)).toEqual(['mid-new', 'mid-old']);
    expect(saveIncomingMessage.mock.calls[0][0].sentAt.toISOString()).toBe('2026-11-29T12:00:00.000Z');
    expect(saveIncomingMessage.mock.calls[1][0].sentAt.toISOString()).toBe('2026-11-21T12:00:00.000Z');
    expect(JSON.stringify(saveIncomingMessage.mock.calls)).not.toContain('agent echo');
  });
});
