import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isAllowedLocalRequest,
  isAuthorizedGsiToken,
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
});
