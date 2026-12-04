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

  it('opens a stored image using the MIME type when the original name is missing', async () => {
    const service = new ImageStorageService();
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const stored = await service.persistFromBytes(jpeg, 'image');
    const opened = await service.open(stored.id, 'image/jpeg');
    expect(opened?.fileName).toBe(stored.fileName);
    expect(opened?.size).toBe(jpeg.length);
    await new Promise<void>((resolve) => {
      opened?.stream.once('close', () => resolve());
      opened?.stream.destroy();
    });
    await service.removeAll([stored]);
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