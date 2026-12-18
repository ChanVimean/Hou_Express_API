import {
  AutomationRoutingService,
  chooseKeywordTrigger,
} from './automation-routing.service.js';

const triggers = [
  {
    id: 'z-contains',
    keyword: 'បញ្ចុះតម្លៃ',
    matchMode: 'CONTAINS' as const,
    priority: 5,
    entryNodeId: 'c',
    versionNo: 2,
    flowId: 'flow-c',
  },
  {
    id: 'b-exact',
    keyword: 'តម្លៃ',
    matchMode: 'EXACT' as const,
    priority: 5,
    entryNodeId: 'e',
    versionNo: 1,
    flowId: 'flow-e',
  },
  {
    id: 'a-exact',
    keyword: 'តម្លៃ',
    matchMode: 'EXACT' as const,
    priority: 5,
    entryNodeId: 'a',
    versionNo: 3,
    flowId: 'flow-a',
  },
  {
    id: 'high-contains',
    keyword: 'តម្លៃ',
    matchMode: 'CONTAINS' as const,
    priority: 6,
    entryNodeId: 'h',
    versionNo: 1,
    flowId: 'flow-h',
  },
];

describe('automation keyword routing', () => {
  it('normalizes Khmer text, Unicode compatibility forms, case and whitespace', () => {
    const picked = chooseKeywordTrigger('  តម្លៃ   បញ្ចុះតម្លៃ ', triggers);
    expect(picked?.id).toBe('high-contains');
    expect(chooseKeywordTrigger(' តម្លៃ ', triggers.slice(0, 3))?.id).toBe(
      'a-exact',
    );
    expect(
      chooseKeywordTrigger('  ＨＥＬＬＯ   World ', [
        { ...triggers[0], keyword: 'hello world', matchMode: 'EXACT' },
      ])?.matchMode,
    ).toBe('EXACT');
  });

  it('orders by priority, then exact before contains, then stable trigger ID', () => {
    expect(chooseKeywordTrigger('តម្លៃ', triggers)?.id).toBe('high-contains');
    expect(chooseKeywordTrigger('តម្លៃ', triggers.slice(0, 3))?.id).toBe(
      'a-exact',
    );
  });

  it('does not route an empty normalized message', () => {
    expect(chooseKeywordTrigger('  ', triggers)).toBeUndefined();
  });
});

describe('AutomationRoutingService', () => {
  const page = {
    isActive: true,
    connectionStatus: 'APPROVED',
    automationSettings: {
      enabled: true,
      pausedAt: null,
      defaultFlowId: 'default-flow',
    },
  };
  const mock = () => ({
    facebookPage: { findUnique: vi.fn().mockResolvedValue(page) },
    conversation: {
      findFirst: vi.fn().mockResolvedValue({ id: 'conversation-a' }),
    },
    automationSession: { findFirst: vi.fn().mockResolvedValue(null) },
    automationFlowVersion: { findFirst: vi.fn() },
    automationFlow: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue({
        id: 'default-flow',
        publishedVersionNo: 4,
        publishedVersion: {
          number: 4,
          triggers: [{ id: 'default-trigger', entryNodeId: 'default-entry' }],
        },
      }),
    },
  });

  it('checks Page eligibility and scopes the conversation to that Page', async () => {
    const prisma = mock();
    prisma.conversation.findFirst.mockResolvedValue(null);
    const service = new AutomationRoutingService(prisma as never);
    await expect(
      service.route({
        pageId: 'page-a',
        conversationId: 'foreign',
        message: 'hi',
      }),
    ).resolves.toEqual({ kind: 'skip', reason: 'CONVERSATION_NOT_FOUND' });
    expect(prisma.conversation.findFirst).toHaveBeenCalledWith({
      where: { id: 'foreign', pageId: 'page-a' },
      select: { id: true, automationPausedAt: true },
    });
  });

  it('uses only current published active-flow triggers and configured default reply', async () => {
    const prisma = mock();
    const service = new AutomationRoutingService(prisma as never);
    await expect(
      service.route({
        pageId: 'page-a',
        conversationId: 'conversation-a',
        message: 'other',
      }),
    ).resolves.toEqual({
      kind: 'route',
      source: 'default_reply',
      flowId: 'default-flow',
      versionNo: 4,
      triggerId: 'default-trigger',
      entryNodeId: 'default-entry',
    });
    expect(prisma.automationFlow.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          pageId: 'page-a',
          isActive: true,
          archivedAt: null,
        }),
      }),
    );
  });

  it('returns an existing session on its pinned version before considering new triggers', async () => {
    const prisma = mock();
    prisma.automationSession.findFirst.mockResolvedValue({
      status: 'RUNNING',
      flowId: 'old-flow',
      versionNo: 2,
      currentNodeId: 'pinned-node',
    });
    prisma.automationFlowVersion.findFirst.mockResolvedValue({ number: 2 });
    const service = new AutomationRoutingService(prisma as never);
    await expect(
      service.route({
        pageId: 'page-a',
        conversationId: 'conversation-a',
        message: 'keyword',
      }),
    ).resolves.toEqual({
      kind: 'route',
      source: 'existing_session',
      flowId: 'old-flow',
      versionNo: 2,
      triggerId: null,
      entryNodeId: 'pinned-node',
    });
    expect(prisma.automationFlow.findMany).not.toHaveBeenCalled();
  });

  it('blocks new triggers during human handover and when Page automation is paused or disabled', async () => {
    const handover = mock();
    handover.automationSession.findFirst.mockResolvedValue({
      status: 'HUMAN_HANDOVER',
    });
    await expect(
      new AutomationRoutingService(handover as never).route({
        pageId: 'page-a',
        conversationId: 'conversation-a',
        message: 'hi',
      }),
    ).resolves.toEqual({ kind: 'skip', reason: 'HUMAN_HANDOVER' });
    for (const [settings, reason] of [
      [
        { ...page.automationSettings, enabled: false },
        'PAGE_AUTOMATION_DISABLED',
      ],
      [
        { ...page.automationSettings, pausedAt: new Date() },
        'PAGE_AUTOMATION_PAUSED',
      ],
    ] as const) {
      const prisma = mock();
      prisma.facebookPage.findUnique.mockResolvedValue({
        ...page,
        automationSettings: settings,
      });
      await expect(
        new AutomationRoutingService(prisma as never).route({
          pageId: 'page-a',
          conversationId: 'conversation-a',
          message: 'hi',
        }),
      ).resolves.toEqual({ kind: 'skip', reason });
      expect(prisma.automationFlow.findMany).not.toHaveBeenCalled();
    }
  });

  it('ignores inactive or unapproved Pages', async () => {
    for (const [pageResult, reason] of [
      [{ ...page, isActive: false }, 'PAGE_INACTIVE'],
      [{ ...page, connectionStatus: 'PENDING' }, 'PAGE_NOT_APPROVED'],
    ] as const) {
      const prisma = mock();
      prisma.facebookPage.findUnique.mockResolvedValue(pageResult);
      await expect(
        new AutomationRoutingService(prisma as never).route({
          pageId: 'page-a',
          conversationId: 'conversation-a',
          message: 'hi',
        }),
      ).resolves.toEqual({ kind: 'skip', reason });
      expect(prisma.conversation.findFirst).not.toHaveBeenCalled();
    }
  });
});
