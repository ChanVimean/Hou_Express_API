import { join } from 'node:path';

export const STORAGE_ROOT = join(process.cwd(), 'uploads');

export const STORAGE_PUBLIC_PREFIX = '/uploads';

export const STORAGE_DEFAULT_FILENAME_LENGTH = 32;
