/**
 * Request guard for the local-only server.
 *
 * When the server binds to loopback, only loopback Host/Origin headers are
 * accepted. This blocks DNS-rebinding pages from reaching the control plane
 * through a browser, while LAN mode (HOST=0.0.0.0) stays open on purpose.
 */

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1']);
const EMBED_DESTINATIONS = new Set([
  'iframe',
  'embed',
  'frame',
  'object',
  'fencedframe',
]);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const IPV6_LITERAL = /^[0-9a-f:.]+$/i;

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

function normalizeHostname(hostname: string): string {
  const lower = hostname.trim().toLowerCase();
  return lower.endsWith('.') ? lower.slice(0, -1) : lower;
}

/** True when the hostname is an IP literal (IPv4, IPv6 or bracketed IPv6). */
export function isIpLiteralHostname(hostname: string): boolean {
  let value = hostname.trim();
  if (value.startsWith('[') && value.endsWith(']')) {
    value = value.slice(1, -1);
  }
  const zone = value.indexOf('%');
  if (zone >= 0) value = value.slice(0, zone);
  if (!value) return false;
  if (value.includes(':')) {
    return (
      IPV6_LITERAL.test(value) && (value.match(/:/g)?.length ?? 0) >= 2
    );
  }
  if (!IPV4_LITERAL.test(value)) return false;
  return value.split('.').every((part) => Number(part) <= 255);
}

function toHostnameSet(
  values: Iterable<string> | undefined,
): Set<string> {
  const result = new Set<string>();
  for (const value of values ?? []) {
    const trimmed = value.trim().toLowerCase();
    if (!trimmed) continue;
    if (trimmed.includes('://')) {
      try {
        result.add(normalizeHostname(new URL(trimmed).hostname));
      } catch {
        // Ignore malformed allowlist entries.
      }
      continue;
    }
    result.add(normalizeHostname(trimmed));
  }
  return result;
}

export interface RequestGuardInput {
  method: string;
  hostHeader?: string;
  originHeader?: string;
  secFetchSite?: string;
  secFetchDest?: string;
  remoteAddress?: string;
  /** True when the server is bound to a loopback address. */
  loopbackOnly: boolean;
  /** Extra allowed hostnames or origins (`ALLOWED_HOSTS`). */
  allowedHosts?: Iterable<string>;
  /** Extra allowed origin hostnames/origins (`ALLOWED_ORIGINS`). */
  allowedOrigins?: Iterable<string>;
  /** Optional shared control token (`CONTROL_TOKEN`). */
  controlToken?: string;
  presentedToken?: string;
  /** Request path; `/gsi` is exempt from the control-token rule. */
  path?: string;
}

export interface RequestGuardDecision {
  ok: boolean;
  status?: number;
  error?: string;
}

/**
 * Unified request guard used for HTTP requests and WebSocket upgrades.
 *
 * - Host must be loopback, the bind host / allowlist, or (in LAN mode) an IP
 *   literal, which blocks DNS-rebinding hostnames in every mode.
 * - Framing/embedding fetch destinations and cross-site requests are rejected.
 * - A present Origin must be same-host, an allowed host or an allowed origin.
 * - Non-loopback unsafe methods need the control token when one is configured.
 */
export function evaluateRequest(input: RequestGuardInput): RequestGuardDecision {
  const fail = (status: number, error: string): RequestGuardDecision => ({
    ok: false,
    status,
    error,
  });

  const hostname = input.hostHeader
    ? hostnameOfHostHeader(input.hostHeader)
    : null;
  if (!hostname) return fail(403, 'Host header required');

  const normalizedHost = normalizeHostname(hostname);
  const extraHosts = toHostnameSet(input.allowedHosts);
  const extraOrigins = toHostnameSet(input.allowedOrigins);
  const hostAllowed =
    LOOPBACK_HOSTNAMES.has(normalizedHost) ||
    extraHosts.has(normalizedHost) ||
    (!input.loopbackOnly && isIpLiteralHostname(normalizedHost));
  if (!hostAllowed) return fail(403, 'Host not allowed');

  const dest = (input.secFetchDest ?? '').trim().toLowerCase();
  if (EMBED_DESTINATIONS.has(dest)) {
    return fail(403, 'Embedding is not allowed');
  }

  const site = (input.secFetchSite ?? '').trim().toLowerCase();
  if (site === 'cross-site') {
    return fail(403, 'Cross-site requests are not allowed');
  }

  if (input.originHeader !== undefined) {
    const originHost = hostnameOfOrigin(input.originHeader);
    if (!originHost) return fail(403, 'Origin not allowed');
    const normalizedOrigin = normalizeHostname(originHost);
    const sameHost = normalizedOrigin === normalizedHost;
    if (
      !sameHost &&
      !extraHosts.has(normalizedOrigin) &&
      !extraOrigins.has(normalizedOrigin)
    ) {
      return fail(403, 'Origin not allowed');
    }
  }

  const method = input.method.toUpperCase();
  if (
    input.controlToken &&
    !SAFE_METHODS.has(method) &&
    input.path !== '/gsi' &&
    !isLoopbackAddress(input.remoteAddress) &&
    !isAuthorizedControlToken(input.presentedToken, input.controlToken)
  ) {
    return fail(
      401,
      'Control token required (x-control-token header or ?token=)',
    );
  }

  return { ok: true };
}
