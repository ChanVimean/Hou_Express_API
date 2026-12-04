import {
  BadRequestException,
  ConflictException,
  Injectable,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { mkdir, stat, unlink, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { uploadDiagnostic } from './upload-diagnostic.js';

export const MAX_IMAGE_COUNT = 30;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_IMAGE_BYTES = 50 * 1024 * 1024;
export type AttachmentType = 'image' | 'file' | 'video' | 'audio';

export type UploadedImageFile = {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
};

export type StoredImage = {
  id: string;
  mimeType: string;
  fileName: string;
  originalName: string;
  size: number;
  buffer: Buffer;
  url: string;
  type: AttachmentType;
};

const IMAGE_FORMATS = [
  { mimeType: 'image/jpeg', extension: 'jpg', matches: (b: Buffer) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mimeType: 'image/png', extension: 'png', matches: (b: Buffer) => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mimeType: 'image/gif', extension: 'gif', matches: (b: Buffer) => b.length >= 6 && ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('ascii')) },
  { mimeType: 'image/webp', extension: 'webp', matches: (b: Buffer) => b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
];
const DOCUMENT_FORMATS = [
  { mimeType: 'application/pdf', extensions: ['pdf'], matches: (b: Buffer) => b.subarray(0, 5).toString('ascii') === '%PDF-' },
  { mimeType: 'text/plain', extensions: ['txt'], matches: (b: Buffer) => !b.includes(0) },
  { mimeType: 'text/csv', extensions: ['csv'], matches: (b: Buffer) => !b.includes(0) },
  { mimeType: 'application/zip', extensions: ['zip'], matches: (b: Buffer) => b.length >= 4 && b.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) },
  { mimeType: 'application/msword', extensions: ['doc'], matches: (b: Buffer) => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) },
  { mimeType: 'application/vnd.ms-excel', extensions: ['xls'], matches: (b: Buffer) => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) },
  { mimeType: 'application/vnd.ms-powerpoint', extensions: ['ppt'], matches: (b: Buffer) => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) },
  { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', extensions: ['docx'], matches: (b: Buffer) => b.length >= 4 && b.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) },
  { mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', extensions: ['xlsx'], matches: (b: Buffer) => b.length >= 4 && b.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) },
  { mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', extensions: ['pptx'], matches: (b: Buffer) => b.length >= 4 && b.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) },
];
const VIDEO_FORMATS = [
  { mimeType: 'video/mp4', extensions: ['mp4'], matches: (b: Buffer) => b.length >= 12 && b.subarray(4, 8).toString('ascii') === 'ftyp' },
];
const MIME_EXTENSIONS: Record<string, string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'video/mp4': ['mp4'],
  'audio/mpeg': ['mp3'],
  'audio/wav': ['wav'],
  'audio/mp4': ['m4a', 'mp4'],
  'audio/webm': ['webm'],
  'audio/ogg': ['ogg', 'oga'],
  'application/pdf': ['pdf'],
};

const AUDIO_FORMATS = [
  { mimeType: 'audio/mpeg', extension: 'mp3', extensions: ['mp3'], matches: (b: Buffer) => b.length >= 3 && (b.subarray(0, 3).toString('ascii') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) },
  { mimeType: 'audio/wav', extension: 'wav', extensions: ['wav'], matches: (b: Buffer) => b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WAVE' },
  { mimeType: 'audio/mp4', extension: 'm4a', extensions: ['m4a', 'mp4'], matches: (b: Buffer) => b.length >= 12 && b.subarray(4, 8).toString('ascii') === 'ftyp' },
  { mimeType: 'audio/webm', extension: 'webm', extensions: ['webm'], matches: (b: Buffer) => b.length >= 4 && b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) },
  { mimeType: 'audio/ogg', extension: 'ogg', extensions: ['ogg', 'oga'], matches: (b: Buffer) => b.length >= 4 && b.subarray(0, 4).toString('ascii') === 'OggS' },
];

@Injectable()
export class ImageStorageService {
  private readonly storageDirectory = join(process.cwd(), 'storage', 'inbox');

  async storeAll(files: UploadedImageFile[], type: AttachmentType = 'image', signal?: AbortSignal, uploadId?: string): Promise<StoredImage[]> {
    uploadDiagnostic(uploadId, 'storage.start', { fileCount: files.length, type, aborted: signal?.aborted ?? false });
    this.assertNotAborted(signal);
    if (!files.length) throw new BadRequestException('At least one image is required');
    if (files.length > MAX_IMAGE_COUNT) throw new BadRequestException(`A maximum of ${MAX_IMAGE_COUNT} images is allowed`);
    const total = files.reduce((sum, file) => sum + file.size, 0);
    if (total > MAX_TOTAL_IMAGE_BYTES) throw new PayloadTooLargeException('The total upload exceeds 50 MB');
    await mkdir(this.storageDirectory, { recursive: true });

    const stored: StoredImage[] = [];
    try {
      for (const [index, file] of files.entries()) {
        uploadDiagnostic(uploadId, 'storage.file.before', { index, aborted: signal?.aborted ?? false });
        this.assertNotAborted(signal);
        stored.push(await this.store(file, type));
        uploadDiagnostic(uploadId, 'storage.file.completed', { index, aborted: signal?.aborted ?? false });
        this.assertNotAborted(signal);
      }
      return stored;
    } catch (error) {
      await this.removeAll(stored);
      throw error;
    }
  }

  async removeAll(images: StoredImage[]) {
    await Promise.all(images.map((image) => unlink(join(this.storageDirectory, image.fileName)).catch(() => undefined)));
  }

  async persistFromBytes(buffer: Buffer, type: AttachmentType, originalName?: string, id?: string): Promise<StoredImage> {
    const formats = type === 'image' ? IMAGE_FORMATS : type === 'video' ? VIDEO_FORMATS : type === 'audio' ? AUDIO_FORMATS : DOCUMENT_FORMATS;
    const format = formats.find((item) => item.matches(buffer));
    if (!format) {
      throw new UnsupportedMediaTypeException('Attachment bytes do not match a supported media type');
    }
    const allowedExtensions = 'extensions' in format ? format.extensions : [format.extension];
    const name = originalName && hasAllowedExtension(originalName, allowedExtensions)
      ? originalName
      : `attachment.${allowedExtensions[0]}`;
    return this.store({
      originalname: name,
      mimetype: format.mimeType,
      size: buffer.length,
      buffer,
    }, type, id);
  }

  async open(attachmentId: string, mimeType: string, originalName?: string) {
    if (!/^[0-9a-f-]{36}$/i.test(attachmentId)) return null;
    const extensions = this.candidateExtensions(mimeType, originalName);
    for (const extension of extensions) {
      const fileName = `${attachmentId}.${extension}`;
      const path = join(this.storageDirectory, fileName);
      try {
        const info = await stat(path);
        return { stream: createReadStream(path), path, fileName, mimeType, size: info.size };
      } catch {
        continue;
      }
    }
    return null;
  }

  private candidateExtensions(mimeType: string, originalName?: string) {
    const extensions: string[] = [];
    const fromName = originalName?.split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (fromName) extensions.push(fromName);
    const fromMime = MIME_EXTENSIONS[mimeType.split(';')[0].trim().toLowerCase()] ?? [];
    for (const extension of fromMime) {
      if (!extensions.includes(extension)) extensions.push(extension);
    }
    return extensions;
  }

  private async store(file: UploadedImageFile, type: AttachmentType, existingId?: string): Promise<StoredImage> {
    if (!file.buffer?.length || file.size !== file.buffer.length) throw new BadRequestException('Invalid image upload');
    if (file.size > MAX_IMAGE_BYTES) throw new PayloadTooLargeException('Each image must be 10 MB or smaller');
    const formats = type === 'image' ? IMAGE_FORMATS : type === 'video' ? VIDEO_FORMATS : type === 'audio' ? AUDIO_FORMATS : DOCUMENT_FORMATS;
    const format = formats.find((item) => item.matches(file.buffer));
    const allowedExtensions = format
      ? ('extensions' in format ? format.extensions : [format.extension])
      : [];
    const extension = format ? resolveUploadExtension(file.originalname, allowedExtensions) : undefined;
    const mimeMatches = type === 'audio'
      ? mimeTypeMatchesAudioFormat(file.mimetype, format?.mimeType)
      : file.mimetype === format?.mimeType;
    if (!format || !mimeMatches || !extension) {
      throw new UnsupportedMediaTypeException(
        type === 'image'
          ? 'Only valid JPEG, PNG, GIF, and WebP images are supported'
          : type === 'video'
            ? 'Only valid MP4 videos are supported'
            : type === 'audio'
              ? 'Only valid MP3, M4A, WAV, WebM/Opus or OGG audio is supported'
            : 'Unsupported or invalid document format',
      );
    }
    const id = existingId ?? randomUUID();
    const storedFileName = `${id}.${extension}`;
    const displayName = hasAllowedExtension(file.originalname, allowedExtensions)
      ? file.originalname
      : `voice.${extension}`;
    const storedPath = join(this.storageDirectory, storedFileName);
    try {
      await writeFile(storedPath, file.buffer, { flag: 'wx' });
    } catch (error) {
      if (existingId && error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') {
        const existing = await this.open(id, format.mimeType, displayName);
        if (existing) {
          return {
            id,
            mimeType: format.mimeType,
            fileName: storedFileName,
            originalName: displayName,
            size: existing.size,
            buffer: file.buffer,
            url: `/api/v1/attachments/${id}/download`,
            type,
          };
        }
      }
      throw error;
    }
    return {
      id,
      mimeType: format.mimeType,
      fileName: storedFileName,
      originalName: displayName,
      size: file.size,
      buffer: file.buffer,
      url: `/api/v1/attachments/${id}/download`,
      type,
    };
  }

  private assertNotAborted(signal?: AbortSignal) {
    if (signal?.aborted) throw new ConflictException('Upload was cancelled');
  }
}

function mimeTypeMatchesAudioFormat(mimetype: string, formatMime?: string) {
  if (!formatMime) return false;
  const base = mimetype.split(';')[0].trim().toLowerCase();
  const declared = formatMime.toLowerCase();
  return base === declared
    || mimetype.startsWith(`${declared};`)
    || (declared === 'audio/mp4' && base === 'audio/x-m4a');
}

function hasAllowedExtension(originalName: string, allowedExtensions: string[]) {
  const extension = originalName.split('.').pop()?.toLowerCase();
  return Boolean(extension && allowedExtensions.includes(extension));
}

/** Use the matched container's extension when uploads omit one, for example MediaRecorder "blob". */
function resolveUploadExtension(originalName: string, allowedExtensions: string[]) {
  const extension = originalName.split('.').pop()?.toLowerCase();
  if (extension && allowedExtensions.includes(extension)) return extension;
  return allowedExtensions[0];
}
