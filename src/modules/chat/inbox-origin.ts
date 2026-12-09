import type { IncomingHttpHeaders } from 'node:http';

export function isTrustedInboxOrigin(origin: string | undefined) {
  if (!origin) return false;
  const url = URL.parse(origin);
  if (url?.origin !== origin || (url.protocol !== 'http:' && url.protocol !== 'https:')) return false;
  const configured = process.env.INBOX_SOCKET_ORIGINS;
  if (configured !== undefined) {
    return configured.split(',').some((allowed) => allowed.trim() === origin);
  }
  return process.env.NODE_ENV !== 'production' &&
    ['http://localhost:3000', 'http://127.0.0.1:3000'].includes(origin);
}

export function inboxRequestOrigin(headers: IncomingHttpHeaders) {
  if (headers.origin !== undefined) return headers.origin;
  // Same-origin browser polling GETs may omit Origin.
  if (headers['sec-fetch-site'] === 'same-origin' && headers.referer) {
    return URL.parse(headers.referer)?.origin;
  }
}
