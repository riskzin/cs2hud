/**
 * Request guard for the local-only server.
 *
 * When the server binds to loopback, only loopback Host/Origin headers are
 * accepted. This blocks DNS-rebinding pages from reaching the control plane
 * through a browser, while LAN mode (HOST=0.0.0.0) stays open on purpose.
 */

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1']);

export function isLoopbackBind(host: string): boolean {
  return LOOPBACK_HOSTNAMES.has(host.toLowerCase());
}

function hostnameOfHostHeader(hostHeader: string): string | null {
  const value = hostHeader.trim().toLowerCase();
  if (!value) return null;
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end > 0 ? value.slice(1, end) : null;
  }
  return value.split(':')[0];
}

function hostnameOfOrigin(origin: string): string | null {
  try {
    const hostname = new URL(origin).hostname.toLowerCase();
    return hostname.startsWith('[') && hostname.endsWith(']')
      ? hostname.slice(1, -1)
      : hostname;
  } catch {
    return null;
  }
}

/**
 * True when the Host and (optional) Origin headers both point at loopback.
 * Missing headers are allowed; malformed ones are rejected.
 */
export function isAllowedLocalRequest(
  hostHeader: string | undefined,
  originHeader: string | undefined,
): boolean {
  if (hostHeader !== undefined) {
    const hostname = hostnameOfHostHeader(hostHeader);
    if (!hostname || !LOOPBACK_HOSTNAMES.has(hostname)) return false;
  }
  if (originHeader !== undefined) {
    const hostname = hostnameOfOrigin(originHeader);
    if (!hostname || !LOOPBACK_HOSTNAMES.has(hostname)) return false;
  }
  return true;
}
