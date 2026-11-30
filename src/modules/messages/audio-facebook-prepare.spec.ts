import { UnprocessableEntityException } from '@nestjs/common';
import { vi } from 'vitest';

const execFileMock = vi.hoisted(() => vi.fn());
const writeFileMock = vi.hoisted(() => vi.fn());
const readFileMock = vi.hoisted(() => vi.fn());
const unlinkMock = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', () => ({
  execFile: execFileMock,
}));

vi.mock('node:fs/promises', () => ({
  writeFile: writeFileMock,
  readFile: readFileMock,
  unlink: unlinkMock,
}));

import { prepareAudioForFacebookUpload, sniffAudioContainer } from './audio-facebook-prepare.js';

function minimalM4aBuffer(bytes = 300): Buffer {
  const buffer = Buffer.alloc(bytes);
  buffer.write('ftyp', 4);
  return buffer;
}

describe('sniffAudioContainer', () => {
  it('detects WebM even when the filename suggests M4A', () => {
    expect(sniffAudioContainer(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01]))).toBe('webm');
  });
});

describe('prepareAudioForFacebookUpload', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('passes verified M4A containers through without transcoding', async () => {
    const buffer = minimalM4aBuffer();
    await expect(prepareAudioForFacebookUpload(buffer, 'audio/mp4', 'voice.m4a')).resolves.toMatchObject({
      buffer,
      mimeType: 'audio/mp4',
      fileName: 'voice.m4a',
      diagnostics: { transcoded: false, sourceContainer: 'm4a', outputContainer: 'm4a' },
    });
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('transcodes WebM bytes even when the MIME type claims audio/mp4', async () => {
    execFileMock.mockImplementation((file, args, _options, callback: (error: Error | null, stdout?: string) => void) => {
      if (String(file).includes('ffprobe') || args.includes('-show_entries')) {
        callback(null, '1.2\n');
        return;
      }
      callback(null, '');
    });
    writeFileMock.mockResolvedValue(undefined);
    readFileMock.mockResolvedValue(minimalM4aBuffer());
    unlinkMock.mockResolvedValue(undefined);

    const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02]);
    await expect(prepareAudioForFacebookUpload(webm, 'audio/mp4', 'voice.m4a')).resolves.toMatchObject({
      mimeType: 'audio/mp4',
      fileName: 'voice.m4a',
      diagnostics: { transcoded: true, sourceContainer: 'webm', outputContainer: 'm4a' },
    });
    const ffmpegCall = execFileMock.mock.calls.find((call) => call[1]?.includes('-c:a'));
    expect(ffmpegCall?.[1]).toEqual(expect.arrayContaining(['-ac', '1', '-ar', '44100', '-b:a', '96k', '-movflags', '+faststart']));
  });

  it('transcodes browser WebM recordings to M4A for Facebook', async () => {
    execFileMock.mockImplementation((file, args, _options, callback: (error: Error | null, stdout?: string) => void) => {
      if (String(file).includes('ffprobe') || args.includes('-show_entries')) {
        callback(null, '2.5\n');
        return;
      }
      callback(null, '');
    });
    writeFileMock.mockResolvedValue(undefined);
    readFileMock.mockResolvedValue(minimalM4aBuffer());
    unlinkMock.mockResolvedValue(undefined);

    await expect(
      prepareAudioForFacebookUpload(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), 'audio/webm;codecs=opus', 'voice.webm'),
    ).resolves.toMatchObject({
      mimeType: 'audio/mp4',
      fileName: 'voice.m4a',
      diagnostics: { transcoded: true, outputContainer: 'm4a', outputBytes: 300 },
    });
    expect(execFileMock).toHaveBeenCalled();
  });

  it('reports when FFmpeg is unavailable for browser recordings', async () => {
    execFileMock.mockImplementation((_file, _args, _options, callback: (error: Error) => void) => {
      callback(Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' }));
    });
    writeFileMock.mockResolvedValue(undefined);
    unlinkMock.mockResolvedValue(undefined);

    await expect(
      prepareAudioForFacebookUpload(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), 'audio/webm', 'voice.webm'),
    ).rejects.toMatchObject({ errorCode: 'FACEBOOK_AUDIO_TRANSCODE_UNAVAILABLE' });
  });

  it('rejects unknown audio types without pretending an extension change converts them', async () => {
    await expect(
      prepareAudioForFacebookUpload(Buffer.from('plain-text-audio'), 'audio/basic', 'voice.txt'),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('rejects pass-through when audio/mp4 label does not match binary contents', async () => {
    await expect(
      prepareAudioForFacebookUpload(Buffer.from('not-a-real-m4a-file-contents'), 'audio/mp4', 'voice.m4a'),
    ).rejects.toMatchObject({ errorCode: 'FACEBOOK_AUDIO_FORMAT_UNSUPPORTED' });
  });
});