import { UnprocessableEntityException } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { uploadDiagnostic } from './upload-diagnostic.js';

const execFileAsync = promisify(execFile);

const META_NATIVE_AUDIO = new Set(['audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/x-m4a']);
const BROWSER_RECORDING_AUDIO = new Set(['audio/webm', 'audio/ogg']);
const MIN_MESSENGER_AUDIO_BYTES = 256;
const MIN_PLAYBACK_DURATION_SEC = 0.05;

export type AudioContainerKind = 'webm' | 'ogg' | 'm4a' | 'mp3' | 'wav' | 'unknown';

export type FacebookAudioPrepareDiagnostics = {
  sourceMime: string;
  sourceContainer: AudioContainerKind;
  sourceBytes: number;
  outputMime: string;
  outputContainer: AudioContainerKind;
  outputBytes: number;
  durationSeconds: number | null;
  transcoded: boolean;
};

export type FacebookAudioPrepareResult = {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  diagnostics: FacebookAudioPrepareDiagnostics;
};

/**
 * Messenger audio attachments accept AAC/M4A, MP3, and WAV per Meta docs.
 * Browser MediaRecorder output is usually WebM/Opus and must be transcoded to AAC in M4A.
 */
export async function prepareAudioForFacebookUpload(
  buffer: Buffer,
  mimeType: string,
  fileName: string,
  uploadId?: string,
): Promise<FacebookAudioPrepareResult> {
  const baseMime = mimeType.split(';')[0].trim().toLowerCase();
  const sourceContainer = sniffAudioContainer(buffer);
  const sourceBytes = buffer.length;

  const mustTranscode =
    BROWSER_RECORDING_AUDIO.has(baseMime)
    || sourceContainer === 'webm'
    || sourceContainer === 'ogg'
    || (META_NATIVE_AUDIO.has(baseMime) && !containerMatchesDeclaredMime(sourceContainer, baseMime));

  if (!mustTranscode && META_NATIVE_AUDIO.has(baseMime) && containerMatchesDeclaredMime(sourceContainer, baseMime)) {
    const normalizedMime = baseMime === 'audio/x-m4a' ? 'audio/mp4' : baseMime;
    const defaultExtension =
      normalizedMime === 'audio/mpeg' ? 'mp3'
        : normalizedMime === 'audio/wav' ? 'wav'
          : 'm4a';
    const diagnostics: FacebookAudioPrepareDiagnostics = {
      sourceMime: baseMime,
      sourceContainer,
      sourceBytes,
      outputMime: normalizedMime,
      outputContainer: sourceContainer,
      outputBytes: sourceBytes,
      durationSeconds: null,
      transcoded: false,
    };
    logAudioPrepareDiagnostics(uploadId, diagnostics);
    return {
      buffer,
      mimeType: normalizedMime,
      fileName: fileName.includes('.') ? fileName : `voice.${defaultExtension}`,
      diagnostics,
    };
  }

  if (!mustTranscode && !BROWSER_RECORDING_AUDIO.has(baseMime) && !META_NATIVE_AUDIO.has(baseMime)) {
    throw new UnprocessableEntityException(
      'This audio format cannot be sent through Facebook Messenger',
      { errorCode: 'FACEBOOK_AUDIO_FORMAT_UNSUPPORTED' },
    );
  }

  if (sourceContainer === 'unknown' && !BROWSER_RECORDING_AUDIO.has(baseMime)) {
    throw new UnprocessableEntityException(
      'Audio file content does not match a Facebook-compatible container',
      { errorCode: 'FACEBOOK_AUDIO_FORMAT_UNSUPPORTED' },
    );
  }

  const converted = await transcodeToMessengerAacM4a(buffer, sourceContainer === 'ogg' ? 'ogg' : 'webm', uploadId);
  const stem = fileName.includes('.') ? fileName.slice(0, fileName.lastIndexOf('.')) : 'voice';
  const diagnostics: FacebookAudioPrepareDiagnostics = {
    sourceMime: baseMime,
    sourceContainer,
    sourceBytes,
    outputMime: 'audio/mp4',
    outputContainer: 'm4a',
    outputBytes: converted.buffer.length,
    durationSeconds: converted.durationSeconds,
    transcoded: true,
  };
  logAudioPrepareDiagnostics(uploadId, diagnostics);
  return {
    buffer: converted.buffer,
    mimeType: 'audio/mp4',
    fileName: `${stem}.m4a`,
    diagnostics,
  };
}

export function sniffAudioContainer(buffer: Buffer): AudioContainerKind {
  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return 'webm';
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'OggS') return 'ogg';
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') return 'm4a';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WAVE') return 'wav';
  if (buffer.length >= 3 && (buffer.subarray(0, 3).toString('ascii') === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0))) return 'mp3';
  return 'unknown';
}

function containerMatchesDeclaredMime(container: AudioContainerKind, baseMime: string): boolean {
  switch (baseMime) {
    case 'audio/mp4':
    case 'audio/x-m4a':
      return container === 'm4a';
    case 'audio/mpeg':
      return container === 'mp3';
    case 'audio/wav':
      return container === 'wav';
    default:
      return false;
  }
}

function logAudioPrepareDiagnostics(uploadId: string | undefined, diagnostics: FacebookAudioPrepareDiagnostics) {
  uploadDiagnostic(uploadId, 'messages.audio.facebook_prepare', {
    ...diagnostics,
    // Safe fields only — no file bytes or tokens.
  });
}

async function transcodeToMessengerAacM4a(
  buffer: Buffer,
  inputSuffix: 'webm' | 'ogg',
  uploadId?: string,
): Promise<{ buffer: Buffer; durationSeconds: number | null }> {
  const ffmpeg = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
  const id = randomUUID();
  const inputPath = join(tmpdir(), `hou-voice-in-${id}.${inputSuffix}`);
  const outputPath = join(tmpdir(), `hou-voice-out-${id}.m4a`);
  try {
    await writeFile(inputPath, buffer);
    await execFileAsync(
      ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        inputPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '44100',
        '-c:a',
        'aac',
        '-b:a',
        '96k',
        '-profile:a',
        'aac_low',
        '-movflags',
        '+faststart',
        '-f',
        'ipod',
        outputPath,
      ],
      { timeout: 120_000, windowsHide: true },
    );
    const output = await readFile(outputPath);
    assertValidMessengerM4a(output);
    const durationSeconds = await probeAudioDurationSeconds(resolveFfprobe(ffmpeg), outputPath);
    if (durationSeconds !== null && durationSeconds < MIN_PLAYBACK_DURATION_SEC) {
      uploadDiagnostic(uploadId, 'messages.audio.transcode_invalid_duration', { durationSeconds });
      throw new UnprocessableEntityException(
        'Converted voice audio has no playable duration for Facebook Messenger',
        { errorCode: 'FACEBOOK_AUDIO_FORMAT_UNSUPPORTED' },
      );
    }
    return { buffer: output, durationSeconds };
  } catch (error) {
    if (error instanceof UnprocessableEntityException) throw error;
    const err = error as NodeJS.ErrnoException;
    const message = error instanceof Error ? error.message : String(error);
    if (err?.code === 'ENOENT' || /ENOENT|not found/i.test(message)) {
      throw new UnprocessableEntityException(
        'Browser voice recordings require FFmpeg on the server to convert WebM/Opus into M4A before Facebook can accept them',
        { errorCode: 'FACEBOOK_AUDIO_TRANSCODE_UNAVAILABLE' },
      );
    }
    uploadDiagnostic(uploadId, 'messages.audio.transcode_failed', { error: message });
    throw new UnprocessableEntityException(
      'Voice recording could not be converted into a Facebook-compatible audio format',
      { errorCode: 'FACEBOOK_AUDIO_FORMAT_UNSUPPORTED' },
    );
  } finally {
    await Promise.all([unlink(inputPath), unlink(outputPath)].map((task) => task.catch(() => undefined)));
  }
}

function assertValidMessengerM4a(buffer: Buffer) {
  if (buffer.length < MIN_MESSENGER_AUDIO_BYTES || sniffAudioContainer(buffer) !== 'm4a') {
    throw new UnprocessableEntityException(
      'Voice recording conversion did not produce a valid M4A container',
      { errorCode: 'FACEBOOK_AUDIO_FORMAT_UNSUPPORTED' },
    );
  }
}

function resolveFfprobe(ffmpegPath: string): string {
  const name = basename(ffmpegPath);
  if (name.includes('ffmpeg')) {
    return join(dirname(ffmpegPath), name.replace(/ffmpeg/i, 'ffprobe'));
  }
  return 'ffprobe';
}

async function probeAudioDurationSeconds(ffprobe: string, filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(
      ffprobe,
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { timeout: 15_000, windowsHide: true },
    );
    const value = Number.parseFloat(String(stdout).trim());
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}