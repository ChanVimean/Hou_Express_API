import { Logger } from '@nestjs/common';

const logger = new Logger('UploadDiagnostics');

/** Development-only, structured tracing. Never include tokens, URLs with credentials, or file bytes. */
export function uploadDiagnostic(uploadId: string | undefined, event: string, details: Record<string, unknown> = {}) {
  if (process.env.NODE_ENV === 'production') return;
  logger.debug(JSON.stringify({ uploadId: uploadId ?? null, event, ...details }));
}
