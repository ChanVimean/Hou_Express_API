import type { Logger } from '@nestjs/common';

type ConnectStage =
  | 'oauth_callback'
  | 'state_validation'
  | 'access_token_exchange'
  | 'long_lived_token_exchange'
  | 'page_discovery'
  | 'page_subscription'
  | 'page_credential_persistence';

function metaCode(value: unknown): number | null {
  if (typeof value === 'string' && /^[0-9]{1,10}$/.test(value)) value = Number(value);
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

export function logConnectFailure(
  logger: Logger,
  stage: ConnectStage,
  reason: string,
  httpStatus: number | null = null,
  error?: { code?: unknown; error_subcode?: unknown; fbtrace_id?: unknown },
  metaPageId?: string,
) {
  const trace = error?.fbtrace_id;
  logger.warn({
    event: 'facebook_connect_error',
    stage,
    reason,
    httpStatus,
    code: metaCode(error?.code),
    error_subcode: metaCode(error?.error_subcode),
    fbtrace_id: typeof trace === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(trace) && trace.trim() === trace ? trace : null,
    ...(metaPageId && /^\d{1,32}$/.test(metaPageId) && metaPageId.trim() === metaPageId ? { metaPageId } : {}),
  });
}
