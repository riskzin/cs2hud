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

/**
 * Optional shared secret for POST /gsi (`GSI_TOKEN` env, matching the
 * `auth.token` value in the GSI cfg). When no token is configured every
 * packet is accepted; otherwise the token must match exactly.
 */
export function isAuthorizedGsiToken(
  received: unknown,
  expected: string | undefined,
): boolean {
  if (!expected) return true;
  if (typeof received !== 'string') return false;

  const left = Buffer.from(received);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;

  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff |= left[index] ^ right[index];
  }
  return diff === 0;
}

/** Alias used for the optional LAN control token (`CONTROL_TOKEN`). */
export const isAuthorizedControlToken = isAuthorizedGsiToken;

/** True for IPv4, IPv6 and IPv4-mapped loopback remote addresses. */
export function isLoopbackAddress(ip: string | undefined): boolean {
  if (!ip) return false;
  return (
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip === '::ffff:127.0.0.1' ||
    ip.startsWith('127.') ||
    ip.startsWith('::ffff:127.')
  );
}
