import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildObserverStepCommand,
  buildSpecPlayerCommand,
  sanitizePlayerName,
} from '../src/telnet';

describe('sanitizePlayerName', () => {
  it('strips quotes and newlines so the command cannot be split', () => {
    assert.equal(sanitizePlayerName('xfl0ud'), 'xfl0ud');
    assert.equal(sanitizePlayerName('a"b'), 'a b');
    assert.equal(sanitizePlayerName('a\nb\r\nc'), 'a b c');
    assert.equal(sanitizePlayerName('  spaced   name  '), 'spaced name');
    assert.equal(sanitizePlayerName('a;b\\c'), 'a b c');
  });

  it('bounds the length', () => {
    assert.equal(sanitizePlayerName('x'.repeat(100)).length, 64);
  });
});

describe('observer commands', () => {
  it('quotes the spec_player target', () => {
    assert.equal(buildSpecPlayerCommand('INS'), 'spec_player "INS"');
    assert.equal(buildSpecPlayerCommand('a"b'), 'spec_player "a b"');
  });

  it('refuses empty names', () => {
    assert.throws(() => buildSpecPlayerCommand('   '), /empty/i);
  });

  it('maps steps to console commands', () => {
    assert.equal(buildObserverStepCommand('next'), 'spec_nextplayer');
    assert.equal(buildObserverStepCommand('prev'), 'spec_prevplayer');
  });
});
