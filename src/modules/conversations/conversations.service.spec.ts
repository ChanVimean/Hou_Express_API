import { vi } from 'vitest';
import { ConversationsService } from './conversations.service.js';

describe('ConversationsService', () => {
  it('adds messaging policy without replacing conversation fields or querying per row', async () => {
    const conversations = [{
      id: 'conversation-1',
      pageId: 'page-1',
      customerPsid: 'psid-1',
      customerName: 'Customer',
      customerProfilePic: null,
      status: 'OPEN',
      lastMessage: 'Hello',
      lastMessageAt: new Date('2026-11-29T12:00:00.000Z'),
      createdAt: new Date('2026-11-20T12:00:00.000Z'),
    }];
    const prisma = {
      facebookPage: { findFirst: vi.fn().mockResolvedValue({ id: 'page-1', isActive: true }) },
      conversation: { findMany: vi.fn().mockResolvedValue(conversations) },
    };
    const messagingPolicy = {
      describeMany: vi.fn().mockResolvedValue(new Map([['conversation-1', {
        mode: 'HUMAN_AGENT',
        canSend: true,
        messaging: { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' },
        lastCustomerMessageAt: '2026-11-27T08:00:00.000Z',
        standardExpiresAt: '2026-11-28T08:00:00.000Z',
        humanAgentExpiresAt: '2026-12-04T08:00:00.000Z',
        humanAgentEnabled: true,
        requiresManualSupportReply: true,
        reason: null,
      }]])),
    };
    const service = new ConversationsService(prisma as never, messagingPolicy as never);

    const result = await service.findByPage('page-1');

    expect(messagingPolicy.describeMany).toHaveBeenCalledTimes(1);
    expect(messagingPolicy.describeMany).toHaveBeenCalledWith(['conversation-1']);
    expect(result[0]).toMatchObject({
      id: 'conversation-1',
      customerPsid: 'psid-1',
      lastMessage: 'Hello',
      messagingPolicy: {
        mode: 'HUMAN_AGENT',
        canSend: true,
        lastCustomerMessageAt: '2026-11-27T08:00:00.000Z',
        standardExpiresAt: '2026-11-28T08:00:00.000Z',
        humanAgentExpiresAt: '2026-12-04T08:00:00.000Z',
        humanAgentEnabled: true,
        requiresManualSupportReply: true,
        reason: null,
      },
    });
    expect(result[0].messagingPolicy).not.toHaveProperty('messaging');
  });
});
