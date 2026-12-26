import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateGsiConfigAccess,
  evaluateRequest,
  isAllowedLocalRequest,
  isAuthorizedControlToken,
  isAuthorizedGsiToken,
  isIpLiteralHostname,
  isLoopbackAddress,
  isLoopbackBind,
} from '../src/guard';

describe('local request guard', () => {
  it('detects loopback bind hosts', () => {
    assert.equal(isLoopbackBind('127.0.0.1'), true);
    assert.equal(isLoopbackBind('localhost'), true);
    assert.equal(isLoopbackBind('::1'), true);
    assert.equal(isLoopbackBind('0.0.0.0'), false);
    assert.equal(isLoopbackBind('192.168.1.50'), false);
  });

  it('accepts loopback Host and same-origin headers', () => {
    assert.equal(isAllowedLocalRequest('127.0.0.1:31982', undefined), true);
    assert.equal(
      isAllowedLocalRequest('localhost:5173', 'http://localhost:5173'),
      true,
    );
    assert.equal(
      isAllowedLocalRequest('[::1]:31982', 'http://[::1]:31982'),
      true,
    );
    assert.equal(isAllowedLocalRequest(undefined, undefined), true);
  });

  it('rejects rebinding hosts and cross-site origins', () => {
    assert.equal(isAllowedLocalRequest('evil.example:31982', undefined), false);
    assert.equal(
      isAllowedLocalRequest('127.0.0.1:31982', 'https://evil.example'),
      false,
    );
    assert.equal(isAllowedLocalRequest('127.0.0.1:31982', 'null'), false);
    assert.equal(isAllowedLocalRequest('[::1', undefined), false);
  });

  it('rejects same-host origins on a different port', () => {
    assert.equal(
      isAllowedLocalRequest('127.0.0.1:31982', 'http://127.0.0.1:8080'),
      false,
    );
    assert.equal(
      isAllowedLocalRequest('localhost:31982', 'http://localhost:5173'),
      false,
    );
    assert.equal(
      isAllowedLocalRequest('127.0.0.1:31982', 'http://127.0.0.1:31982'),
      true,
    );
  });
});

describe('optional GSI token guard', () => {
  it('accepts any token when no GSI_TOKEN is configured', () => {
    assert.equal(isAuthorizedGsiToken(undefined, undefined), true);
    assert.equal(isAuthorizedGsiToken('anything', ''), true);
  });

  it('requires an exact match once GSI_TOKEN is configured', () => {
    assert.equal(isAuthorizedGsiToken('secret', 'secret'), true);
    assert.equal(isAuthorizedGsiToken('Secret', 'secret'), false);
    assert.equal(isAuthorizedGsiToken('secre', 'secret'), false);
    assert.equal(isAuthorizedGsiToken(undefined, 'secret'), false);
    assert.equal(isAuthorizedGsiToken(123, 'secret'), false);
  });

  it('uses the same shared-token check for the control token', () => {
    assert.equal(isAuthorizedControlToken('pin', 'pin'), true);
    assert.equal(isAuthorizedControlToken('pin', undefined), true);
    assert.equal(isAuthorizedControlToken('nope', 'pin'), false);
  });
});

describe('loopback remote addresses', () => {
  it('accepts IPv4, IPv6 and mapped loopback forms', () => {
    assert.equal(isLoopbackAddress('127.0.0.1'), true);
    assert.equal(isLoopbackAddress('127.0.0.2'), true);
    assert.equal(isLoopbackAddress('::1'), true);
    assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  });

  it('rejects LAN and missing addresses', () => {
    assert.equal(isLoopbackAddress('192.168.1.50'), false);
    assert.equal(isLoopbackAddress('::ffff:192.168.1.50'), false);
    assert.equal(isLoopbackAddress('10.0.0.2'), false);
    assert.equal(isLoopbackAddress(undefined), false);
    assert.equal(isLoopbackAddress(''), false);
  });

  it('recognizes IP literals but not hostnames', () => {
    assert.equal(isIpLiteralHostname('127.0.0.1'), true);
    assert.equal(isIpLiteralHostname('192.168.1.50'), true);
    assert.equal(isIpLiteralHostname('[::1]'), true);
    assert.equal(isIpLiteralHostname('::ffff:192.168.1.50'), true);
    assert.equal(isIpLiteralHostname('evilexample'), false);
    assert.equal(isIpLiteralHostname('evil.example'), false);
    assert.equal(isIpLiteralHostname('999.1.1.1'), false);
  });
});

describe('evaluateRequest unified guard', () => {
  const local = {
    method: 'GET',
    hostHeader: '127.0.0.1:31982',
    loopbackOnly: true,
  };

  it('accepts loopback requests and rejects forged or missing hosts', () => {
    assert.equal(evaluateRequest(local).ok, true);
    assert.equal(
      evaluateRequest({ ...local, hostHeader: 'localhost:5173' }).ok,
      true,
    );
    assert.equal(
      evaluateRequest({ ...local, hostHeader: 'evil.example:31982' }).ok,
      false,
    );
    assert.equal(evaluateRequest({ ...local, hostHeader: undefined }).ok, false);
  });

  it('allows IP literals in LAN mode but not unlisted hostnames', () => {
    const lan = {
      method: 'GET',
      hostHeader: '192.168.1.50:31982',
      loopbackOnly: false,
    };
    assert.equal(evaluateRequest(lan).ok, true);
    assert.equal(
      evaluateRequest({ ...lan, hostHeader: 'evil.example:31982' }).ok,
      false,
    );
    assert.equal(
      evaluateRequest({ ...lan, hostHeader: 'hud.lan:31982' }).ok,
      false,
    );
    assert.equal(
      evaluateRequest({
        ...lan,
        hostHeader: 'hud.lan:31982',
        allowedHosts: ['hud.lan'],
      }).ok,
      true,
    );
    assert.equal(
      evaluateRequest({ ...lan, hostHeader: '127.0.0.1:31982' }).ok,
      true,
    );
  });

  it('rejects framing and cross-site requests', () => {
    for (const secFetchDest of ['iframe', 'embed', 'frame', 'object']) {
      assert.equal(
        evaluateRequest({ ...local, secFetchDest }).ok,
        false,
        secFetchDest,
      );
    }
    assert.equal(
      evaluateRequest({ ...local, secFetchDest: 'image' }).ok,
      true,
    );
    assert.equal(
      evaluateRequest({ ...local, secFetchSite: 'cross-site' }).ok,
      false,
    );
    assert.equal(
      evaluateRequest({ ...local, secFetchSite: 'same-origin' }).ok,
      true,
    );
  });

  it('checks Origin against the request host and port', () => {
    assert.equal(
      evaluateRequest({ ...local, originHeader: 'http://127.0.0.1:31982' }).ok,
      true,
    );
    assert.equal(
      evaluateRequest({ ...local, originHeader: 'http://127.0.0.1:5173' }).ok,
      false,
      'same hostname on another port is a different origin',
    );
    assert.equal(
      evaluateRequest({
        ...local,
        hostHeader: 'localhost:31982',
        originHeader: 'http://localhost:31982',
      }).ok,
      true,
    );
    assert.equal(
      evaluateRequest({
        ...local,
        hostHeader: 'localhost:31982',
        originHeader: 'http://localhost:5173',
      }).ok,
      false,
    );
    assert.equal(
      evaluateRequest({ ...local, originHeader: 'http://evil.example' }).ok,
      false,
    );
    assert.equal(
      evaluateRequest({ ...local, originHeader: 'null' }).ok,
      false,
    );
    const lan = {
      method: 'GET',
      hostHeader: '192.168.1.50:31982',
      loopbackOnly: false,
    };
    assert.equal(
      evaluateRequest({ ...lan, originHeader: 'http://192.168.1.9:8080' }).ok,
      false,
    );
    assert.equal(
      evaluateRequest({
        ...lan,
        originHeader: 'http://192.168.1.9:8080',
        allowedOrigins: ['192.168.1.9'],
      }).ok,
      true,
    );
    assert.equal(
      evaluateRequest({
        ...lan,
        originHeader: 'http://192.168.1.9:8080',
        allowedOrigins: ['http://192.168.1.9:8080'],
      }).ok,
      true,
    );
    assert.equal(
      evaluateRequest({
        ...lan,
        originHeader: 'http://192.168.1.9:8080',
        allowedOrigins: ['http://192.168.1.9:9090'],
      }).ok,
      false,
      'a full allowed origin must match the port exactly',
    );
  });

  it('requires CONTROL_TOKEN for non-loopback unsafe requests', () => {
    const request = {
      method: 'POST',
      hostHeader: '192.168.1.50:31982',
      loopbackOnly: false,
      remoteAddress: '192.168.1.9',
      controlToken: 'secret',
      path: '/api/refresh',
    };
    assert.equal(evaluateRequest(request).ok, false);
    assert.equal(evaluateRequest(request).status, 401);
    assert.equal(
      evaluateRequest({ ...request, presentedToken: 'secret' }).ok,
      true,
    );
    assert.equal(
      evaluateRequest({ ...request, presentedToken: 'wrong' }).ok,
      false,
    );
    // Loopback remotes, safe methods and /gsi are exempt.
    assert.equal(
      evaluateRequest({ ...request, remoteAddress: '127.0.0.1' }).ok,
      true,
    );
    assert.equal(
      evaluateRequest({ ...request, method: 'GET', path: '/api/state' }).ok,
      true,
    );
    assert.equal(evaluateRequest({ ...request, path: '/gsi' }).ok, true);
  });
});

describe('GSI config access guard', () => {
  const remote = {
    remoteAddress: '192.168.1.50',
    gsiTokenConfigured: true,
  };

  it('allows loopback reads and reads without a configured GSI token', () => {
    assert.equal(
      evaluateGsiConfigAccess({ ...remote, remoteAddress: '127.0.0.1' }).ok,
      true,
    );
    assert.equal(
      evaluateGsiConfigAccess({
        remoteAddress: '192.168.1.50',
        gsiTokenConfigured: false,
      }).ok,
      true,
    );
  });

  it('denies non-loopback reads while GSI_TOKEN is set', () => {
    const denied = evaluateGsiConfigAccess(remote);
    assert.equal(denied.ok, false);
    assert.equal(denied.status, 403);
    assert.match(denied.error ?? '', /loopback/);
  });

  it('requires the matching CONTROL_TOKEN on non-loopback reads', () => {
    const missing = evaluateGsiConfigAccess({
      ...remote,
      controlToken: 'secret',
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.status, 401);

    const wrong = evaluateGsiConfigAccess({
      ...remote,
      controlToken: 'secret',
      presentedToken: 'nope',
    });
    assert.equal(wrong.ok, false);
    assert.equal(wrong.status, 401);

    assert.equal(
      evaluateGsiConfigAccess({
        ...remote,
        controlToken: 'secret',
        presentedToken: 'secret',
      }).ok,
      true,
    );
  });
});
