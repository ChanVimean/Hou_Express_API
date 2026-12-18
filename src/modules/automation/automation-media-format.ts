import type { AttachmentType } from '../messages/image-storage.service.js';

export const automationMediaTypes = [
  'image',
  'audio',
  'video',
  'file',
] as const;
export const automationMediaIdPattern = /^[a-z0-9]{20,40}$/;

// Browser MediaRecorder commonly emits Opus in WebM or Ogg. These containers
// are inputs only; automation delivery stores a normalized MP3.
export function browserAudioFormat(bytes: Buffer) {
  if (
    bytes.length >= 4 &&
    bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
  )
    return 'audio/webm';
  if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'OggS')
    return 'audio/ogg';
  return null;
}

type Box = { type: string; start: number; end: number };

function boxes(bytes: Buffer, start: number, end: number): Box[] {
  const result: Box[] = [];
  for (let offset = start; offset < end;) {
    if (offset + 8 > end || result.length >= 4096) return [];
    const size = bytes.readUInt32BE(offset);
    if (size < 8 || offset + size > end) return [];
    result.push({
      type: bytes.toString('ascii', offset + 4, offset + 8),
      start: offset + 8,
      end: offset + size,
    });
    offset += size;
  }
  return result;
}

function mp4Tracks(bytes: Buffer, type: AttachmentType) {
  const root = boxes(bytes, 0, bytes.length);
  const movie = root.find((box) => box.type === 'moov');
  const children = (parent?: Box) =>
    parent ? boxes(bytes, parent.start, parent.end) : [];
  if (
    root[0]?.type !== 'ftyp' ||
    !movie ||
    !root.some((box) => box.type === 'mdat' && box.end > box.start)
  )
    return false;
  const tracks = children(movie)
    .filter((box) => box.type === 'trak')
    .map((track) => {
      const media = children(track).find((box) => box.type === 'mdia');
      const mediaBoxes = children(media);
      const handler = mediaBoxes.find((box) => box.type === 'hdlr');
      const info = mediaBoxes.find((box) => box.type === 'minf');
      const table = children(info).find((box) => box.type === 'stbl');
      const descriptions = children(table).find((box) => box.type === 'stsd');
      const kind =
        handler && handler.end - handler.start >= 12
          ? bytes.toString('ascii', handler.start + 8, handler.start + 12)
          : '';
      const codecs =
        descriptions && descriptions.end - descriptions.start >= 16
          ? boxes(bytes, descriptions.start + 8, descriptions.end).map(
              (box) => box.type,
            )
          : [];
      return { kind, codecs };
    });
  const video = tracks.filter((track) => track.kind === 'vide');
  const audio = tracks.filter((track) => track.kind === 'soun');
  const matches = (track: (typeof tracks)[number], allowed: string[]) =>
    track.codecs.length > 0 &&
    track.codecs.every((codec) => allowed.includes(codec));
  if (!audio.every((track) => matches(track, ['mp4a']))) return false;
  return type === 'video'
    ? video.length > 0 &&
        video.every((track) => matches(track, ['avc1', 'avc3']))
    : audio.length > 0 && video.length === 0;
}

function wavPcm(bytes: Buffer) {
  if (bytes.length < 44 || bytes.readUInt32LE(4) + 8 !== bytes.length)
    return false;
  let format = false;
  let data = false;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4);
    if (offset + 8 + size > bytes.length) return false;
    const chunk = bytes.toString('ascii', offset, offset + 4);
    if (chunk === 'fmt ' && size >= 16)
      format = bytes.readUInt16LE(offset + 8) === 1;
    if (chunk === 'data' && size > 0) data = true;
    offset += 8 + size + (size % 2);
  }
  return format && data;
}

function mp3Frame(bytes: Buffer) {
  let offset = 0;
  if (bytes.length >= 10 && bytes.toString('ascii', 0, 3) === 'ID3') {
    if (bytes.subarray(6, 10).some((byte) => byte > 127)) return false;
    offset =
      bytes.subarray(6, 10).reduce((length, byte) => (length << 7) | byte, 0) +
      10;
    if (bytes[3] === 4 && bytes[5] & 0x10) offset += 10;
  }
  if (offset + 24 > bytes.length) return false;
  const [first, second, third] = bytes.subarray(offset, offset + 3);
  const version = (second >> 3) & 3;
  const rateIndex = (third >> 4) & 15;
  const sampleIndex = (third >> 2) & 3;
  if (
    first !== 0xff ||
    (second & 0xe6) !== 0xe2 ||
    version === 1 ||
    rateIndex === 0 ||
    rateIndex === 15 ||
    sampleIndex === 3
  )
    return false;
  const bitrates =
    version === 3
      ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
      : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  const sampleRate =
    [44100, 48000, 32000][sampleIndex] /
    (version === 3 ? 1 : version === 2 ? 2 : 4);
  const frameLength =
    Math.floor(
      ((version === 3 ? 144000 : 72000) * bitrates[rateIndex]) / sampleRate,
    ) +
    ((third >> 1) & 1);
  return offset + frameLength <= bytes.length;
}

export function automationMediaFormat(bytes: Buffer, type: AttachmentType) {
  if (type === 'file') {
    return /^%PDF-[12]\.[0-9]/.test(bytes.toString('ascii', 0, 8)) &&
      /%%EOF\s*$/.test(bytes.subarray(-1024).toString('latin1'))
      ? { mimeType: 'application/pdf', extension: 'pdf' }
      : null;
  }
  if (type === 'video') {
    return mp4Tracks(bytes, type)
      ? { mimeType: 'video/mp4', extension: 'mp4' }
      : null;
  }
  if (type === 'audio') {
    if (
      bytes.toString('ascii', 0, 4) === 'RIFF' &&
      bytes.toString('ascii', 8, 12) === 'WAVE' &&
      wavPcm(bytes)
    )
      return { mimeType: 'audio/wav', extension: 'wav' };
    if (mp4Tracks(bytes, type))
      return { mimeType: 'audio/mp4', extension: 'm4a' };
    if (mp3Frame(bytes)) return { mimeType: 'audio/mpeg', extension: 'mp3' };
    return null;
  }
  if (
    bytes.length >= 20 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff &&
    bytes.at(-2) === 0xff &&
    bytes.at(-1) === 0xd9
  )
    return { mimeType: 'image/jpeg', extension: 'jpg' };
  if (
    bytes.length >= 45 &&
    bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
    bytes.toString('ascii', 12, 16) === 'IHDR' &&
    bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND'
  )
    return { mimeType: 'image/png', extension: 'png' };
  if (
    bytes.length >= 15 &&
    /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6)) &&
    bytes.at(-1) === 0x3b
  )
    return { mimeType: 'image/gif', extension: 'gif' };
  if (
    bytes.length >= 20 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.readUInt32LE(4) + 8 === bytes.length &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  )
    return { mimeType: 'image/webp', extension: 'webp' };
  return null;
}
