import { BadRequestException } from '@nestjs/common';
import { validateDraft, validatePublishableDraft } from './automation-draft.js';

const graph = {
  nodes: [
    {
      id: 'start',
      type: 'text',
      data: { text: 'Hello' },
      position: { x: 0, y: 10 },
    },
  ],
  edges: [],
};
const keyword = {
  kind: 'KEYWORD',
  matchMode: 'EXACT',
  keyword: '  ＨＥＬＬＯ   World ',
  entryNodeId: 'start',
};
const fallback = { kind: 'DEFAULT_REPLY', entryNodeId: 'start' };

describe('automation draft validation', () => {
  it('accepts empty drafts and normalizes keyword and default rules', () => {
    expect(validateDraft({ nodes: [], edges: [] }, []).triggers).toEqual([]);
    expect(validateDraft(graph, [keyword, fallback]).triggers).toEqual([
      { ...keyword, keyword: 'hello world', priority: 0 },
      { ...fallback, priority: 0 },
    ]);
    expect(keyword.keyword).toBe('  ＨＥＬＬＯ   World ');
  });

  it.each([
    [graph, [keyword, { ...keyword, keyword: 'hello world' }]],
    [graph, [fallback, fallback]],
    [graph, [{ ...fallback, keyword: 'invalid' }]],
    [graph, [{ ...keyword, matchMode: 'UNSUPPORTED' }]],
    [graph, [{ ...keyword, priority: 2.5 }]],
    [graph, [{ ...fallback, entryNodeId: 'missing' }]],
    [{ ...graph, nodes: [graph.nodes[0], graph.nodes[0]] }, []],
    [
      { ...graph, edges: [{ id: 'edge', source: 'start', target: 'missing' }] },
      [],
    ],
    [
      {
        ...graph,
        nodes: [{ ...graph.nodes[0], data: { text: 'x'.repeat(100_000) } }],
      },
      [],
    ],
  ])(
    'rejects malformed, duplicate or oversized drafts (%#)',
    (invalidGraph, invalidTriggers) => {
      expect(() => validateDraft(invalidGraph, invalidTriggers)).toThrow(
        BadRequestException,
      );
    },
  );
});

describe('automation publish validation', () => {
  const branched = {
    nodes: [
      {
        id: 'choice',
        type: 'condition',
        data: { keyword: 'help', matchMode: 'EXACT' },
      },
      { id: 'yes', type: 'handover' },
      { id: 'no', type: 'end' },
    ],
    edges: [
      { id: 'yes-edge', source: 'choice', target: 'yes', sourceHandle: 'true' },
      { id: 'no-edge', source: 'choice', target: 'no', sourceHandle: 'false' },
    ],
  };
  const entry = [{ kind: 'DEFAULT_REPLY', entryNodeId: 'choice' }];

  it('accepts both branches and checks the format version', () => {
    expect(validatePublishableDraft(branched, entry, 1).graph).toEqual(
      branched,
    );
    expect(() => validatePublishableDraft(branched, entry, 2)).toThrow(
      'Unsupported draft format',
    );
  });

  it('rejects missing branches, unreachable nodes, cycles and missing triggers', () => {
    expect(() =>
      validatePublishableDraft(
        { ...branched, edges: branched.edges.slice(0, 1) },
        entry,
        1,
      ),
    ).toThrow('true and one false branch');
    expect(() =>
      validatePublishableDraft(
        {
          ...branched,
          nodes: [...branched.nodes, { id: 'unreachable', type: 'end' }],
        },
        entry,
        1,
      ),
    ).toThrow('reachable');
    expect(() =>
      validatePublishableDraft(
        {
          ...branched,
          edges: [
            { ...branched.edges[0], target: 'choice' },
            branched.edges[1],
          ],
        },
        entry,
        1,
      ),
    ).toThrow('cycles');
    expect(() => validatePublishableDraft(branched, [], 1)).toThrow(
      'Add a trigger',
    );
  });

  it('rejects empty text and unknown node types on publish', () => {
    const fallback = [{ kind: 'DEFAULT_REPLY', entryNodeId: 'n' }];
    expect(() =>
      validatePublishableDraft(
        { nodes: [{ id: 'n', type: 'text', data: { text: ' ' } }], edges: [] },
        fallback,
        1,
      ),
    ).toThrow('requires text');
    expect(() =>
      validatePublishableDraft(
        { nodes: [{ id: 'n', type: 'unknown' }], edges: [] },
        fallback,
        1,
      ),
    ).toThrow('unsupported type');
  });

  it('accepts the existing advanced node contracts with option ID branches', () => {
    const advanced = {
      nodes: [
        { id: 'start', type: 'start', data: {} },
        {
          id: 'media',
          type: 'media',
          data: { mediaType: 'image', url: 'https://cdn.example.com/item.jpg' },
        },
        {
          id: 'replies',
          type: 'quick-replies',
          data: {
            prompt: 'Choose',
            options: [
              { id: 'one', label: 'One' },
              { id: 'two', label: 'Two' },
            ],
          },
        },
        {
          id: 'input',
          type: 'user-input',
          data: { prompt: 'Your name?', variable: 'customer_name' },
        },
        {
          id: 'buttons',
          type: 'buttons',
          data: { prompt: 'Confirm?', options: [{ id: 'yes', label: 'Yes' }] },
        },
        { id: 'end', type: 'end', data: {} },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'media' },
        { id: 'e2', source: 'media', target: 'replies' },
        { id: 'e3', source: 'replies', target: 'input', sourceHandle: 'one' },
        { id: 'e4', source: 'replies', target: 'buttons', sourceHandle: 'two' },
        { id: 'e5', source: 'input', target: 'buttons' },
        { id: 'e6', source: 'buttons', target: 'end', sourceHandle: 'yes' },
      ],
    };
    expect(
      validatePublishableDraft(
        advanced,
        [{ kind: 'DEFAULT_REPLY', entryNodeId: 'start' }],
        1,
      ).graph,
    ).toEqual(advanced);
  });

  it.each([
    [{ mediaType: 'image', url: 'http://cdn.example.com/a.png' }, 'media'],
    [{ mediaType: 'image', url: 'https://127.0.0.1/a.png' }, 'media'],
    [{ mediaType: 'document', url: 'https://cdn.example.com/a' }, 'media'],
    [{ prompt: '', options: [{ id: 'a', label: 'A' }] }, 'quick-replies'],
    [
      {
        prompt: 'Choose',
        options: [
          { id: 'a', label: 'A' },
          { id: 'a', label: 'B' },
        ],
      },
      'quick-replies',
    ],
    [
      { prompt: 'Choose', options: [{ id: 'a', label: 'A'.repeat(21) }] },
      'buttons',
    ],
    [{ prompt: 'Name', variable: '__automation' }, 'user-input'],
  ])('rejects malformed advanced data %#', (data, type) => {
    const graph = {
      nodes: [
        { id: 'choice', type, data },
        { id: 'end', type: 'end', data: {} },
      ],
      edges: [
        {
          id: 'edge',
          source: 'choice',
          target: 'end',
          ...(type === 'quick-replies' || type === 'buttons'
            ? { sourceHandle: 'wrong' }
            : {}),
        },
      ],
    };
    expect(() =>
      validatePublishableDraft(
        graph,
        [{ kind: 'DEFAULT_REPLY', entryNodeId: 'choice' }],
        1,
      ),
    ).toThrow(BadRequestException);
  });

  it('rejects missing and unknown option branches', () => {
    const graph = {
      nodes: [
        {
          id: 'choice',
          type: 'quick-replies',
          data: {
            prompt: 'Choose',
            options: [
              { id: 'a', label: 'A' },
              { id: 'b', label: 'B' },
            ],
          },
        },
        { id: 'end', type: 'end', data: {} },
      ],
      edges: [
        { id: 'edge', source: 'choice', target: 'end', sourceHandle: 'a' },
      ],
    };
    expect(() =>
      validatePublishableDraft(
        graph,
        [{ kind: 'DEFAULT_REPLY', entryNodeId: 'choice' }],
        1,
      ),
    ).toThrow('one outgoing edge per option');
  });
});
