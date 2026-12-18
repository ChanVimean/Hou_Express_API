import { automationMediaFormat } from './automation-media-format.js';

function box(type: string, ...parts: Buffer[]) {
  const bytes = Buffer.concat([Buffer.alloc(8), ...parts]);
  bytes.writeUInt32BE(bytes.length);
  bytes.write(type, 4, 'ascii');
  return bytes;
}

function mp4(kind: string, codec: string) {
  return Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\0\0')),
    box(
      'moov',
      box(
        'trak',
        box(
          'mdia',
          box('hdlr', Buffer.alloc(8), Buffer.from(kind)),
          box(
            'minf',
            box(
              'stbl',
              box('stsd', Buffer.alloc(8), box(codec, Buffer.alloc(8))),
            ),
          ),
        ),
      ),
    ),
    box('mdat', Buffer.from([1, 2, 3])),
  ]);
}

describe('automation upload format validation', () => {
  it('distinguishes H.264 MP4 from audio-only M4A and rejects unknown video codecs', () => {
    const video = mp4('vide', 'avc1');
    const audio = mp4('soun', 'mp4a');
    expect(automationMediaFormat(video, 'video')?.mimeType).toBe('video/mp4');
    expect(automationMediaFormat(audio, 'audio')?.mimeType).toBe('audio/mp4');
    expect(automationMediaFormat(video, 'audio')).toBeNull();
    expect(automationMediaFormat(audio, 'video')).toBeNull();
    expect(automationMediaFormat(mp4('vide', 'hvc1'), 'video')).toBeNull();
    expect(automationMediaFormat(video.subarray(0, -2), 'video')).toBeNull();
  });

  it('recognizes framed MP3 audio and PDF, and rejects disguised HTML', () => {
    const mp3 = Buffer.alloc(417);
    mp3.set([0xff, 0xfb, 0x90, 0]);
    expect(automationMediaFormat(mp3, 'audio')?.mimeType).toBe('audio/mpeg');
    expect(automationMediaFormat(mp3.subarray(0, 100), 'audio')).toBeNull();
    expect(
      automationMediaFormat(Buffer.from('%PDF-1.4\n%%EOF\n'), 'file')?.mimeType,
    ).toBe('application/pdf');
    expect(
      automationMediaFormat(Buffer.from('<html>not a PDF</html>'), 'file'),
    ).toBeNull();
  });
});
