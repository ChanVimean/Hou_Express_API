import { UnsupportedMediaTypeException } from '@nestjs/common';
import { vi } from 'vitest';
import { ImageStorageService } from './image-storage.service.js';

const WEBM_HEADER = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);

describe('ImageStorageService audio uploads', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('accepts MediaRecorder blobs without a file extension when bytes are WebM', async () => {
    const service = new ImageStorageService();
    const stored = await service.storeAll([{
      originalname: 'blob',
      mimetype: 'audio/webm;codecs=opus',
      size: WEBM_HEADER.length,
      buffer: WEBM_HEADER,
    }], 'audio');

    expect(stored).toHaveLength(1);
    expect(stored[0].mimeType).toBe('audio/webm');
    expect(stored[0].fileName).toMatch(/\.webm$/);
    expect(stored[0].originalName).toBe('voice.webm');
    await service.removeAll(stored);
  });

  it('rejects mismatched audio MIME labels even when the extension looks valid', async () => {
    const service = new ImageStorageService();
    await expect(service.storeAll([{
      originalname: 'voice.mp3',
      mimetype: 'audio/mpeg',
      size: WEBM_HEADER.length,
      buffer: WEBM_HEADER,
    }], 'audio')).rejects.toBeInstanceOf(UnsupportedMediaTypeException);
  });
});