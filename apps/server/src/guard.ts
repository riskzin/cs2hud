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

interface HostAuthority {
  hostname: string;
  port: string | undefined;
}

interface ParsedOrigin {
  protocol: 'http:' | 'https:';
  hostname: string;
  port: string;
  explicitPort: boolean;
}

function parseHostAuthority(hostHeader: string): HostAuthority | null {
  const value = hostHeader.trim().toLowerCase();
  if (!value) return null;
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end <= 0) return null;
    const hostname = value.slice(1, end);
    const rest = value.slice(end + 1);
    if (!rest) return { hostname, port: undefined };
    if (!rest.startsWith(':')) return null;
    const port = rest.slice(1);
    if (!/^\d+$/.test(port)) return null;
    return { hostname, port };
  }
  const colon = value.indexOf(':');
  if (colon === -1) return { hostname: value, port: undefined };
  if (value.indexOf(':', colon + 1) !== -1) return null;
  const hostname = value.slice(0, colon);
  const port = value.slice(colon + 1);
  if (!hostname || !/^\d+$/.test(port)) return null;
  return { hostname, port };
}

function parseOrigin(origin: string): ParsedOrigin | null {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const rawHostname = url.hostname.toLowerCase();
    const hostname = normalizeHostname(
      rawHostname.startsWith('[') && rawHostname.endsWith(']')
        ? rawHostname.slice(1, -1)
        : rawHostname,
    );
    if (!hostname) return null;
    return {
      protocol: url.protocol,
      hostname,
      port: url.port || (url.protocol === 'https:' ? '443' : '80'),
      explicitPort: url.port !== '',
    };
  } catch {
    return null;
  }
}

function originMatchesHost(origin: ParsedOrigin, host: HostAuthority): boolean {
  if (origin.hostname !== normalizeHostname(host.hostname)) return false;
  if (host.port !== undefined) return origin.port === host.port;
  // A Host without a port refers to the scheme's default port (80 or 443).
  return !origin.explicitPort;
}

function originMatchesAllowed(
  allowed: ParsedOrigin,
  origin: ParsedOrigin,
): boolean {
  return (
    allowed.protocol === origin.protocol &&
    allowed.hostname === origin.hostname &&
    allowed.port === origin.port
  );
}

/**
 * True when the Host and (optional) Origin headers both point at loopback.
 * Missing headers are allowed; malformed ones and port mismatches are rejected.
 */
export function isAllowedLocalRequest(
  hostHeader: string | undefined,
  originHeader: string | undefined,
): boolean {
  let host: HostAuthority | undefined;
  if (hostHeader !== undefined) {
    const parsedHost = parseHostAuthority(hostHeader);
    if (
      !parsedHost ||
      !LOOPBACK_HOSTNAMES.has(normalizeHostname(parsedHost.hostname))
    ) {
      return false;
    }
    host = parsedHost;
  }
  if (originHeader !== undefined) {
    const origin = parseOrigin(originHeader);
    if (!origin || !LOOPBACK_HOSTNAMES.has(origin.hostname)) return false;
    if (host && !originMatchesHost(origin, host)) return false;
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
      const origin = parseOrigin(trimmed);
      if (origin) result.add(origin.hostname);
      continue;
    }
    result.add(normalizeHostname(trimmed));
  }
  return result;
}

function toAllowedOriginSet(values: Iterable<string> | undefined): {
  hostnames: Set<string>;
  origins: ParsedOrigin[];
} {
  const hostnames = new Set<string>();
  const origins: ParsedOrigin[] = [];
  for (const value of values ?? []) {
    const trimmed = value.trim().toLowerCase();
    if (!trimmed) continue;
    if (trimmed.includes('://')) {
      const origin = parseOrigin(trimmed);
      if (origin) origins.push(origin);
      continue;
    }
    const hostname = normalizeHostname(trimmed);
    if (hostname) hostnames.add(hostname);
  }
  return { hostnames, origins };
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
  /** Extra allowed hostnames or URLs (`ALLOWED_HOSTS`). */
  allowedHosts?: Iterable<string>;
  /**
   * Extra allowed origins (`ALLOWED_ORIGINS`): bare hostnames match any port
   * and http(s) scheme; full URLs match scheme, hostname and port exactly.
   */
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

export interface GsiConfigAccessInput {
  remoteAddress?: string;
  gsiTokenConfigured: boolean;
  controlToken?: string;
  presentedToken?: string;
}

/**
 * `/api/gsi/config` embeds GSI_TOKEN in the generated config. Loopback reads
 * stay available; non-loopback reads need CONTROL_TOKEN while GSI_TOKEN is set.
 */
export function evaluateGsiConfigAccess(
  input: GsiConfigAccessInput,
): RequestGuardDecision {
  if (!input.gsiTokenConfigured || isLoopbackAddress(input.remoteAddress)) {
    return { ok: true };
  }
  if (
    input.controlToken &&
    isAuthorizedControlToken(input.presentedToken, input.controlToken)
  ) {
    return { ok: true };
  }
  return input.controlToken
    ? {
        ok: false,
        status: 401,
        error: 'Control token required (x-control-token header or ?token=)',
      }
    : {
        ok: false,
        status: 403,
        error: 'GSI config is only available on loopback while GSI_TOKEN is set',
      };
}

/**
 * Unified request guard used for HTTP requests and WebSocket upgrades.
 *
 * - Host must be loopback, the bind host / allowlist, or (in LAN mode) an IP
 *   literal, which blocks DNS-rebinding hostnames in every mode.
 * - Framing/embedding fetch destinations and cross-site requests are rejected.
 * - A present Origin must match the request host and port, or an origin in
 *   ALLOWED_ORIGINS (bare hostnames allow any port; full URLs match exactly).
 * - Non-loopback unsafe methods need the control token when one is configured.
 */
export function evaluateRequest(input: RequestGuardInput): RequestGuardDecision {
  const fail = (status: number, error: string): RequestGuardDecision => ({
    ok: false,
    status,
    error,
  });

  const host = input.hostHeader ? parseHostAuthority(input.hostHeader) : null;
  if (!host) return fail(403, 'Host header required');

  const normalizedHost = normalizeHostname(host.hostname);
  const extraHosts = toHostnameSet(input.allowedHosts);
  const extraOrigins = toAllowedOriginSet(input.allowedOrigins);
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
    const origin = parseOrigin(input.originHeader);
    if (!origin) return fail(403, 'Origin not allowed');
    const sameHost = originMatchesHost(origin, host);
    const allowedOrigin =
      extraOrigins.hostnames.has(origin.hostname) ||
      extraOrigins.origins.some((allowed) =>
        originMatchesAllowed(allowed, origin),
      );
    if (!sameHost && !allowedOrigin) {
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
