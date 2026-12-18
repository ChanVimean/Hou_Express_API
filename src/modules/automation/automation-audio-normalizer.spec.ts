import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserAudioFormat } from './automation-media-format.js';
import { normalizeAutomationAudio } from './automation-audio-normalizer.js';

function wav(seconds: number) {
  const bytes = Buffer.alloc(44 + seconds * 16000);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

function box(type: string, ...parts: Buffer[]) {
  const bytes = Buffer.concat([Buffer.alloc(8), ...parts]);
  bytes.writeUInt32BE(bytes.length);
  bytes.write(type, 4, 'ascii');
  return bytes;
}

function m4a(seconds: number) {
  const header = Buffer.alloc(20);
  header.writeUInt32BE(1000, 12);
  header.writeUInt32BE(seconds * 1000, 16);
  return Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\0\0')),
    box(
      'moov',
      box(
        'trak',
        box(
          'mdia',
          box('mdhd', header),
          box('hdlr', Buffer.alloc(8), Buffer.from('soun')),
          box(
            'minf',
            box(
              'stbl',
              box('stsd', Buffer.alloc(8), box('mp4a', Buffer.alloc(8))),
            ),
          ),
        ),
      ),
    ),
    box('mdat', Buffer.from([1, 2, 3])),
  ]);
}

function mp3(frames: number) {
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0]);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

const ffmpegAvailable = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 2000 });
    return true;
  } catch {
    return false;
  }
})();

describe('automation audio preparation', () => {
  it('passes Messenger-native PCM WAV through without conversion tools', async () => {
    const bytes = wav(1);
    const result = await normalizeAutomationAudio(bytes, 'audio/wav');
    expect(result).toMatchObject({
      mimeType: 'audio/wav',
      extension: 'wav',
      durationSeconds: 1,
    });
    expect(result.buffer).toBe(bytes);
  });

  it('accepts structurally valid MP3 and M4A without FFmpeg or FFprobe', async () => {
    const mp3Bytes = mp3(40);
    const mp3Result = await normalizeAutomationAudio(mp3Bytes, 'audio/mpeg');
    expect(mp3Result.mimeType).toBe('audio/mpeg');
    expect(mp3Result.buffer).toBe(mp3Bytes);
    expect(mp3Result.durationSeconds).toBeGreaterThan(1);
    const m4aBytes = m4a(1);
    const m4aResult = await normalizeAutomationAudio(
      m4aBytes,
      'audio/mp4;codecs=mp4a.40.2',
    );
    expect(m4aResult.mimeType).toBe('audio/mp4');
    expect(m4aResult.buffer).toBe(m4aBytes);
    expect(m4aResult.durationSeconds).toBe(1);
  });

  it('rejects mismatched declarations, malformed audio and excessive duration', async () => {
    const webm = Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
      Buffer.alloc(32),
    ]);
    expect(browserAudioFormat(webm)).toBe('audio/webm');
    await expect(normalizeAutomationAudio(webm, 'audio/ogg')).rejects.toThrow(
      'Unsupported or mismatched',
    );
    await expect(
      normalizeAutomationAudio(
        Buffer.from('<html>invalid</html>'),
        'audio/webm',
      ),
    ).rejects.toThrow('Unsupported or mismatched');
    await expect(
      normalizeAutomationAudio(wav(301), 'audio/wav'),
    ).rejects.toThrow('five minutes');
  });

  it.skipIf(!ffmpegAvailable)(
    'reuses Shared Inbox conversion for WebM/Opus',
    async () => {
      const directory = mkdtempSync(join(tmpdir(), 'automation-audio-test-'));
      try {
        const source = join(directory, 'recording.webm');
        execFileSync(
          'ffmpeg',
          [
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=440:duration=1',
            '-c:a',
            'libopus',
            '-y',
            source,
          ],
          { timeout: 10000 },
        );
        const result = await normalizeAutomationAudio(
          readFileSync(source),
          'audio/webm;codecs=opus',
        );
        expect(result.mimeType).toBe('audio/mp4');
        expect(result.extension).toBe('m4a');
        expect(result.durationSeconds).toBeGreaterThan(0.9);
        expect(result.durationSeconds).toBeLessThan(1.2);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
});
