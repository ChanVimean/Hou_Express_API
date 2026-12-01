import { Buffer } from 'node:buffer';

export interface StorageFileInput {
  buffer: Buffer;
  originalName: string;
  mimeType: string;
}

export interface StorageCreateOptions {
  folder: string;
  file: StorageFileInput;
  filename?: string;
}

export interface StorageUpdateOptions {
  file: StorageFileInput;
}

export interface StoredFileDto {
  filename: string;
  originalName: string;
  path: string;
  folder: string;
  mimeType: string;
  size: number;
}

export interface StorageFileInfoDto {
  filename: string;
  path: string;
  folder: string;
  size: number;
  createdAt: Date;
  modifiedAt: Date;
  isFile: boolean;
}
