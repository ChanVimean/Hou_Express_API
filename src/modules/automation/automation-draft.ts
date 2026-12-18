import { BadRequestException } from '@nestjs/common';
import { isIP } from 'node:net';
import type { Prisma } from '../../generated/prisma/client.js';
import { automationMediaIdPattern, automationMediaTypes } from './automation-media-format.js';

export const emptyGraph = { nodes: [], edges: [] };

const idPattern = /^[\w-]{1,100}$/;
const maxDraftBytes = 96 * 1024;

export function normalizeAutomationKeyword(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function fail(message: string): never {
  throw new BadRequestException(message);
}

function objectWithFields(
  value: unknown,
  fields: readonly string[],
  label: string,
) {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => !fields.includes(key))
  ) {
    fail(`${label} contains invalid fields`);
  }
  return value;
}

export function publicHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443')
  ) {
    return false;
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/gu, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    /\.(?:localhost|local|internal|test|invalid|onion)$/u.test(hostname)
  ) {
    return false;
  }
  const addressType = isIP(hostname);
  if (addressType === 4) {
    const octets = hostname.split('.').map(Number);
    const [a, b] = octets;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    ) {
      return false;
    }
  } else if (addressType === 6) {
    // Permit only globally routed IPv6 unicast. Reject mapped and local ranges.
    if (!/^[23][0-9a-f]{0,3}:/u.test(hostname)) return false;
  } else if (!hostname.includes('.')) {
    return false;
  }
  return true;
}

export function isAutomationDeliveryUrl(value: string) {
  try {
    return /^\/automation\/media\/[a-z0-9]{20,40}\/delivery\/?$/i.test(
      decodeURIComponent(new URL(value).pathname),
    );
  } catch {
    return false;
  }
}

function optionList(value: unknown, label: string, min: number, max: number) {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    fail(`${label} requires ${min} to ${max} options`);
  }
  const ids = new Set<string>();
  return value.map((item) => {
    const option = objectWithFields(item, ['id', 'label'], `${label} option`);
    const optionId = id(option.id, `${label} option ID`);
    if (ids.has(optionId)) fail(`${label} option IDs must be unique`);
    ids.add(optionId);
    if (
      typeof option.label !== 'string' ||
      !option.label.trim() ||
      [...option.label].length > 20
    ) {
      fail(`${label} option labels must contain 1 to 20 characters`);
    }
    return { id: optionId, label: option.label };
  });
}

function prompt(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim() || [...value].length > 2000) {
    fail(`${label} requires a prompt of 1 to 2000 characters`);
  }
  return value;
}

function validateOutgoingHandles(
  nodeId: string,
  expectedHandles: readonly string[] | null,
  links: { sourceHandle?: string | null }[],
) {
  if (expectedHandles === null) {
    if (links.length > 1 || links.some((edge) => edge.sourceHandle != null)) {
      fail(`Node ${nodeId} requires at most one unbranched outgoing edge`);
    }
    return;
  }
  const handles = links.map((edge) => edge.sourceHandle);
  if (
    handles.length !== expectedHandles.length ||
    handles.some((handle) => typeof handle !== 'string') ||
    new Set(handles).size !== handles.length ||
    expectedHandles.some((handle) => !handles.includes(handle))
  ) {
    fail(`Node ${nodeId} requires exactly one outgoing edge per option`);
  }
}

function id(value: unknown, label: string) {
  if (typeof value !== 'string' || !idPattern.test(value))
    fail(`${label} is invalid`);
  return value;
}

function validateJson(value: unknown, depth = 0): void {
  if (depth > 12) fail('Draft JSON exceeds the maximum nesting depth');
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return;
  if (Array.isArray(value)) {
    for (const item of value) validateJson(item, depth + 1);
    return;
  }
  if (!isRecord(value)) fail('Draft must contain JSON values only');
  for (const [key, item] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key))
      fail('Invalid draft JSON key');
    validateJson(item, depth + 1);
  }
}

export function validateDraft(graph: unknown, triggers: unknown) {
  validateJson({ graph, triggers });
  if (Buffer.byteLength(JSON.stringify({ graph, triggers })) > maxDraftBytes)
    fail('Draft is too large');

  const definition = objectWithFields(graph, ['nodes', 'edges'], 'Graph');
  const { nodes, edges } = definition;
  if (
    !Array.isArray(nodes) ||
    nodes.length > 200 ||
    !Array.isArray(edges) ||
    edges.length > 400
  ) {
    fail('Graph must contain at most 200 nodes and 400 edges');
  }

  const nodeIds = new Set<string>();
  for (const input of nodes) {
    const node = objectWithFields(
      input,
      ['id', 'type', 'data', 'position'],
      'Node',
    );
    const nodeId = id(node.id, 'Node ID');
    id(node.type, 'Node type');
    if (node.data !== undefined && !isRecord(node.data))
      fail('Node data must be an object');
    if (node.position !== undefined) {
      const position = objectWithFields(
        node.position,
        ['x', 'y'],
        'Node position',
      );
      if (!Number.isFinite(position.x) || !Number.isFinite(position.y))
        fail('Node position requires finite x and y');
    }
    if (nodeIds.has(nodeId)) fail('Duplicate node ID');
    nodeIds.add(nodeId);
  }

  const edgeIds = new Set<string>();
  for (const input of edges) {
    const edge = objectWithFields(
      input,
      ['id', 'source', 'target', 'sourceHandle', 'targetHandle', 'data'],
      'Edge',
    );
    const edgeId = id(edge.id, 'Edge ID');
    if (edgeIds.has(edgeId)) fail('Duplicate edge ID');
    edgeIds.add(edgeId);
    if (
      !nodeIds.has(id(edge.source, 'Edge source')) ||
      !nodeIds.has(id(edge.target, 'Edge target'))
    ) {
      fail('Edge references a missing node');
    }
    if (edge.sourceHandle != null) id(edge.sourceHandle, 'Source handle');
    if (edge.targetHandle != null) id(edge.targetHandle, 'Target handle');
    if (edge.data !== undefined && !isRecord(edge.data))
      fail('Edge data must be an object');
  }

  if (!Array.isArray(triggers) || triggers.length > 100)
    fail('Draft must contain at most 100 triggers');
  const triggerKeys = new Set<string>();
  const normalizedTriggers = triggers.map((input) => {
    const rule = objectWithFields(
      input,
      ['kind', 'keyword', 'matchMode', 'entryNodeId', 'priority'],
      'Trigger',
    );
    const entryNodeId = id(rule.entryNodeId, 'Trigger entry node');
    if (!nodeIds.has(entryNodeId)) fail('Trigger references a missing node');
    const priority = rule.priority === undefined ? 0 : rule.priority;
    if (
      typeof priority !== 'number' ||
      !Number.isInteger(priority) ||
      priority < -2147483648 ||
      priority > 2147483647
    ) {
      fail('Trigger priority must be a signed 32-bit integer');
    }

    if (rule.kind === 'DEFAULT_REPLY') {
      if (rule.keyword !== undefined || rule.matchMode !== undefined)
        fail('Default reply cannot have a keyword or match mode');
      if (triggerKeys.has('default'))
        fail('Only one default reply is allowed per draft');
      triggerKeys.add('default');
      return { kind: 'DEFAULT_REPLY' as const, entryNodeId, priority };
    }

    if (
      rule.kind !== 'KEYWORD' ||
      (rule.matchMode !== 'EXACT' && rule.matchMode !== 'CONTAINS') ||
      typeof rule.keyword !== 'string'
    )
      fail('Keyword trigger requires a keyword and match mode');
    const keyword = normalizeAutomationKeyword(rule.keyword);
    if (!keyword || [...keyword].length > 191)
      fail('Keyword must contain 1 to 191 characters');
    const key = `${rule.matchMode}:${keyword}`;
    if (triggerKeys.has(key)) fail('Duplicate keyword and match mode');
    triggerKeys.add(key);
    return {
      kind: 'KEYWORD' as const,
      matchMode:
        rule.matchMode === 'EXACT' ? ('EXACT' as const) : ('CONTAINS' as const),
      keyword,
      entryNodeId,
      priority,
    };
  });

  return {
    graph: definition as Prisma.InputJsonObject,
    triggers: normalizedTriggers,
  };
}

export function validatePublishableDraft(
  graph: unknown,
  triggers: unknown,
  formatVersion: number,
) {
  if (formatVersion !== 1) fail('Unsupported draft format version');
  const draft = validateDraft(graph, triggers);
  if (!draft.triggers.length) fail('Add a trigger before publishing');
  const { nodes, edges } = draft.graph as unknown as {
    nodes: { id: string; type: string; data?: Record<string, unknown> }[];
    edges: { source: string; target: string; sourceHandle?: string | null }[];
  };
  const outgoing = new Map<string, typeof edges>();
  for (const edge of edges) {
    const existing = outgoing.get(edge.source) ?? [];
    existing.push(edge);
    outgoing.set(edge.source, existing);
  }

  for (const node of nodes) {
    const links = outgoing.get(node.id) ?? [];
    const label = `Node ${node.id}`;
    if (node.type === 'condition') {
      const data = objectWithFields(node.data, ['keyword', 'matchMode'], label);
      if (
        typeof data.keyword !== 'string' ||
        !data.keyword.trim() ||
        [...data.keyword.trim()].length > 191 ||
        (data.matchMode !== 'EXACT' && data.matchMode !== 'CONTAINS')
      ) {
        fail(`${label} requires a keyword and match mode`);
      }
      const handles = new Set(links.map((edge) => edge.sourceHandle));
      if (links.length !== 2 || !handles.has('true') || !handles.has('false')) {
        fail(`${label} requires exactly one true and one false branch`);
      }
      continue;
    }
    if (node.type === 'text') {
      const data = objectWithFields(node.data, ['text'], label);
      if (
        typeof data.text !== 'string' ||
        !data.text.trim() ||
        [...data.text].length > 2000
      ) {
        fail(`${label} requires text of 1 to 2000 characters`);
      }
    } else if (node.type === 'media') {
      const data = objectWithFields(node.data, ['mediaType', 'url', 'mediaId'], label);
      const attachment = data.mediaId !== undefined
        ? typeof data.mediaId === 'string' && automationMediaIdPattern.test(data.mediaId) && data.url === undefined
        : publicHttpsUrl(data.url) && !isAutomationDeliveryUrl(data.url);
      if (
        !automationMediaTypes.some((type) => type === data.mediaType) || !attachment
      ) {
        fail(`${label} requires a supported media type and a mediaId or public HTTPS URL`);
      }
      validateOutgoingHandles(node.id, null, links);
      continue;
    } else if (node.type === 'quick-replies') {
      const data = objectWithFields(node.data, ['prompt', 'options'], label);
      prompt(data.prompt, label);
      const options = optionList(data.options, label, 1, 13);
      validateOutgoingHandles(
        node.id,
        options.map((option) => option.id),
        links,
      );
      continue;
    } else if (node.type === 'buttons') {
      const data = objectWithFields(node.data, ['prompt', 'options'], label);
      prompt(data.prompt, label);
      const options = optionList(data.options, label, 1, 3);
      validateOutgoingHandles(
        node.id,
        options.map((option) => option.id),
        links,
      );
      continue;
    } else if (node.type === 'user-input') {
      const data = objectWithFields(node.data, ['prompt', 'variable'], label);
      prompt(data.prompt, label);
      if (
        typeof data.variable !== 'string' ||
        !/^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(data.variable)
      ) {
        fail(`${label} requires a safe variable name`);
      }
      validateOutgoingHandles(node.id, null, links);
      continue;
    } else if (['start', 'end', 'handover'].includes(node.type)) {
      objectWithFields(node.data ?? {}, [], label);
    } else {
      fail(`${label} has an unsupported type`);
    }
    const max = node.type === 'end' || node.type === 'handover' ? 0 : 1;
    if (
      links.length > max ||
      (node.type === 'start' && links.length !== 1) ||
      links.some((edge) => edge.sourceHandle != null)
    ) {
      fail(`${label} has invalid outgoing edges`);
    }
  }

  const visited = new Set<string>();
  const visiting = new Set<string>();
  function visit(nodeId: string) {
    if (visiting.has(nodeId)) fail('Published flows cannot contain cycles');
    if (visited.has(nodeId)) return;
    visiting.add(nodeId);
    for (const edge of outgoing.get(nodeId) ?? []) visit(edge.target);
    visiting.delete(nodeId);
    visited.add(nodeId);
  }
  for (const trigger of draft.triggers) visit(trigger.entryNodeId);
  if (visited.size !== nodes.length)
    fail('Every node must be reachable from a trigger');
  return draft;
}
