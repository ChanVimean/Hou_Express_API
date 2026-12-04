function isLocalDevHost(hostname: string) {
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  return false;
}

/** Local Next.js origins. Reflects the request origin so credentialed XHR is not status 0. */
export function allowLocalFrontendOrigin(
  origin: string | undefined,
  callback: (error: Error | null, allow?: boolean) => void,
) {
  if (!origin) {
    callback(null, true);
    return;
  }
  try {
    const url = new URL(origin);
    const local =
      (url.protocol === "http:" || url.protocol === "https:") &&
      isLocalDevHost(url.hostname);
    // Engine.IO treats callback(Error) as a websocket transport failure.
    callback(null, local);
  } catch {
    callback(null, false);
  }
}
