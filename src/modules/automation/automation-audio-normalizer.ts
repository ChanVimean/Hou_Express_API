import { UnsupportedMediaTypeException } from '@nestjs/common';
import { prepareAudioForFacebookUpload } from '../messages/audio-facebook-prepare.js';
import {
  automationMediaFormat,
  browserAudioFormat,
} from './automation-media-format.js';

export const MAX_AUTOMATION_AUDIO_SECONDS = 300;
const MIN_AUTOMATION_AUDIO_SECONDS = 0.05;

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

function wavDuration(bytes: Buffer): number | null {
  let byteRate = 0;
  let dataBytes = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4);
    if (offset + 8 + size > bytes.length) return null;
    const kind = bytes.toString('ascii', offset, offset + 4);
    if (kind === 'fmt ' && size >= 16) {
      const channels = bytes.readUInt16LE(offset + 10);
      const sampleRate = bytes.readUInt32LE(offset + 12);
      byteRate = bytes.readUInt32LE(offset + 16);
      const blockAlign = bytes.readUInt16LE(offset + 20);
      const bits = bytes.readUInt16LE(offset + 22);
      if (
        bytes.readUInt16LE(offset + 8) !== 1 ||
        !channels ||
        !sampleRate ||
        !bits ||
        blockAlign !== (channels * bits) / 8 ||
        byteRate !== sampleRate * blockAlign
      )
        return null;
    }
    if (kind === 'data') dataBytes += size;
    offset += 8 + size + (size % 2);
  }
  return byteRate && dataBytes ? dataBytes / byteRate : null;
}

function mp3Duration(bytes: Buffer): number | null {
  let offset = 0;
  if (bytes.toString('ascii', 0, 3) === 'ID3') {
    if (bytes.length < 10 || bytes.subarray(6, 10).some((byte) => byte > 127))
      return null;
    offset =
      bytes.subarray(6, 10).reduce((size, byte) => (size << 7) | byte, 0) + 10;
    if (bytes[3] === 4 && bytes[5] & 0x10) offset += 10;
  }
  const mpeg1Rates = [
    0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
  ];
  const mpeg2Rates = [
    0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160,
  ];
  const sampleRates = [44100, 48000, 32000];
  let seconds = 0;
  let frames = 0;
  while (offset + 4 <= bytes.length) {
    if (
      bytes.length - offset === 128 &&
      bytes.toString('ascii', offset, offset + 3) === 'TAG'
    )
      break;
    if (
      bytes[offset] === 0 &&
      bytes.subarray(offset).every((byte) => byte === 0)
    )
      return frames ? seconds : null;
    const first = bytes[offset],
      second = bytes[offset + 1],
      third = bytes[offset + 2];
    const version = (second >> 3) & 3;
    const layer = (second >> 1) & 3;
    const bitrateIndex = (third >> 4) & 15;
    const sampleIndex = (third >> 2) & 3;
    if (
      first !== 0xff ||
      (second & 0xe0) !== 0xe0 ||
      version === 1 ||
      layer !== 1 ||
      !bitrateIndex ||
      bitrateIndex === 15 ||
      sampleIndex === 3
    )
      return null;
    const rate =
      sampleRates[sampleIndex] / (version === 3 ? 1 : version === 2 ? 2 : 4);
    const bitrate = (version === 3 ? mpeg1Rates : mpeg2Rates)[bitrateIndex];
    const length =
      Math.floor(((version === 3 ? 144000 : 72000) * bitrate) / rate) +
      ((third >> 1) & 1);
    if (length < 4 || offset + length > bytes.length) return null;
    seconds += (version === 3 ? 1152 : 576) / rate;
    offset += length;
    frames++;
    if (seconds > MAX_AUTOMATION_AUDIO_SECONDS) return seconds;
  }
  return frames &&
    (offset === bytes.length ||
      (bytes.length - offset === 128 &&
        bytes.toString('ascii', offset, offset + 3) === 'TAG'))
    ? seconds
    : null;
}

function m4aDuration(bytes: Buffer): number | null {
  const movie = boxes(bytes, 0, bytes.length).find(
    (box) => box.type === 'moov',
  );
  if (!movie) return null;
  const tracks = boxes(bytes, movie.start, movie.end).filter(
    (box) => box.type === 'trak',
  );
  const durations: number[] = [];
  for (const track of tracks) {
    const media = boxes(bytes, track.start, track.end).find(
      (box) => box.type === 'mdia',
    );
    if (!media) return null;
    const parts = boxes(bytes, media.start, media.end);
    const handler = parts.find((box) => box.type === 'hdlr');
    if (
      !handler ||
      bytes.toString('ascii', handler.start + 8, handler.start + 12) !== 'soun'
    )
      continue;
    const header = parts.find((box) => box.type === 'mdhd');
    if (!header) return null;
    const version = bytes[header.start];
    const timescaleOffset = header.start + (version === 1 ? 20 : 12);
    const durationOffset = timescaleOffset + 4;
    if (
      ![0, 1].includes(version) ||
      durationOffset + (version === 1 ? 8 : 4) > header.end
    )
      return null;
    const timescale = bytes.readUInt32BE(timescaleOffset);
    const units =
      version === 1
        ? Number(bytes.readBigUInt64BE(durationOffset))
        : bytes.readUInt32BE(durationOffset);
    if (!timescale || !Number.isSafeInteger(units)) return null;
    durations.push(units / timescale);
  }
  return durations.length === 1 ? durations[0] : null;
}

function verifiedDuration(bytes: Buffer, mimeType: string) {
  const duration =
    mimeType === 'audio/wav'
      ? wavDuration(bytes)
      : mimeType === 'audio/mpeg'
        ? mp3Duration(bytes)
        : mimeType === 'audio/mp4'
          ? m4aDuration(bytes)
          : null;
  if (
    duration === null ||
    !Number.isFinite(duration) ||
    duration < MIN_AUTOMATION_AUDIO_SECONDS ||
    duration > MAX_AUTOMATION_AUDIO_SECONDS
  )
    throw new UnsupportedMediaTypeException(
      'Audio duration must be between 0.05 seconds and five minutes',
    );
  return duration;
}

export async function normalizeAutomationAudio(
  bytes: Buffer,
  declaredMime: string,
) {
  const native = automationMediaFormat(bytes, 'audio');
  const browser = browserAudioFormat(bytes);
  const detected = native?.mimeType ?? browser;
  const mime = declaredMime.split(';')[0].trim().toLowerCase();
  if (
    !detected ||
    ![
      detected,
      'application/octet-stream',
      ...(detected === 'audio/mp4' ? ['audio/x-m4a'] : []),
      ...(detected === 'audio/ogg' ? ['application/ogg'] : []),
    ].includes(mime)
  )
    throw new UnsupportedMediaTypeException(
      'Unsupported or mismatched audio recording',
    );

  // Shared Inbox already passes Messenger-native audio through unchanged and
  // converts only browser WebM/Ogg recordings to AAC/M4A when FFmpeg is present.
  const inputExtension =
    native?.extension ?? (browser === 'audio/ogg' ? 'ogg' : 'webm');
  const prepared = await prepareAudioForFacebookUpload(
    bytes,
    detected,
    `voice.${inputExtension}`,
  );
  const output = automationMediaFormat(prepared.buffer, 'audio');
  if (!output || output.mimeType !== prepared.mimeType)
    throw new UnsupportedMediaTypeException('Prepared audio is invalid');
  return {
    buffer: prepared.buffer,
    mimeType: output.mimeType,
    extension: output.extension,
    durationSeconds: verifiedDuration(prepared.buffer, output.mimeType),
  };
}
