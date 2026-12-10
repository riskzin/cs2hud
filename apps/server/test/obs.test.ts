import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { obsAuthString } from '../src/obs';

const sha = (value: string) =>
  createHash('sha256').update(value).digest('base64');

describe('obsAuthString', () => {
  it('matches the obs-websocket v5 challenge algorithm', () => {
    const password = 'supersecret';
    const salt = 'salt123';
    const challenge = 'challenge456';

    assert.equal(
      obsAuthString(password, salt, challenge),
      sha(sha(password + salt) + challenge),
    );
  });

  it('is deterministic and a full SHA-256 base64 digest', () => {
    const value = obsAuthString('pw', 's', 'c');
    assert.equal(value, obsAuthString('pw', 's', 'c'));
    assert.equal(value.length, 44);
    assert.match(value, /^[A-Za-z0-9+/]+=*$/);
  });
});
