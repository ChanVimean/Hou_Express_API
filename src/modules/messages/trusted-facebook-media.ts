import {
  BadGatewayException,
  GatewayTimeoutException,
  GoneException,
  PayloadTooLargeException,
} from '@nestjs/common';

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;

export function parseTrustedFacebookUrl(value: string, base?: URL): URL {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw new BadGatewayException('Attachment URL is invalid');
  }
  const host = url.hostname.toLowerCase();
  const isFacebookCdn =
    host === 'lookaside.fbsbx.com' ||
    host === 'cdn.fbsbx.com' ||
    host.endsWith('.fbcdn.net');
  if (url.protocol !== 'https:' || url.username || url.password || !isFacebookCdn) {
    throw new BadGatewayException('Attachment provider is not trusted');
  }
  return url;
}

export async function fetchTrustedFacebookMedia(initialUrl: string): Promise<{
  buffer: Buffer;
  contentType: string;
}> {
  let url = parseTrustedFacebookUrl(initialUrl);

  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'TimeoutError') {
        throw new GatewayTimeoutException('Attachment provider request timed out');
      }
      throw new BadGatewayException('Unable to retrieve attachment');
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new BadGatewayException('Attachment redirect is invalid');
      if (redirectCount === MAX_REDIRECTS) {
        throw new BadGatewayException('Attachment redirect limit exceeded');
      }
      url = parseTrustedFacebookUrl(location, url);
      continue;
    }

    if ([401, 403, 404, 410].includes(response.status)) {
      throw new GoneException('Attachment URL has expired or is no longer available');
    }
    if (!response.ok) {
      throw new BadGatewayException('Attachment provider returned an error');
    }

    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_ATTACHMENT_BYTES) {
      throw new PayloadTooLargeException('Attachment exceeds the 10 MB limit');
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_ATTACHMENT_BYTES) {
      throw new PayloadTooLargeException('Attachment exceeds the 10 MB limit');
    }
    const contentType = response.headers.get('content-type')?.split(';')[0].toLowerCase() ?? '';
    return { buffer: bytes, contentType };
  }

  throw new BadGatewayException('Unable to retrieve attachment');
}
