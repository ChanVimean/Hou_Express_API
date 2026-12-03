import { BadRequestException } from '@nestjs/common';

import { basename, extname, normalize } from 'node:path';

import { randomUUID } from 'node:crypto';
import { STORAGE_PUBLIC_PREFIX } from './storage.constants.js';

export function generateFilename(originalName: string): string {
  const extension = extname(originalName).toLowerCase();

  return `${randomUUID()}${extension}`;
}

export function sanitizeFilename(filename: string): string {
  const safeName = basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');

  if (!safeName || safeName === '.' || safeName === '..') {
    throw new BadRequestException('Invalid filename');
  }

  return safeName;
}

export function sanitizeFolder(folder: string): string {
  const normalized = normalize(folder)
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');

  if (
    !normalized ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.includes('/../')
  ) {
    throw new BadRequestException('Invalid storage folder');
  }

  return normalized;
}

export function normalizeStoragePath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');

  if (!normalized.startsWith(`${STORAGE_PUBLIC_PREFIX}/`)) {
    throw new BadRequestException('Invalid storage path');
  }

  const relativePath = normalized.replace(`${STORAGE_PUBLIC_PREFIX}/`, '');

  const safePath = normalize(relativePath).replace(/\\/g, '/');

  if (
    safePath === '..' ||
    safePath.startsWith('../') ||
    safePath.includes('/../') ||
    safePath.startsWith('/')
  ) {
    throw new BadRequestException('Invalid storage path');
  }

  return safePath;
}

export function getExtension(filename: string): string {
  return extname(filename).toLowerCase();
}
