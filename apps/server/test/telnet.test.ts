import assert from 'node:assert/strict';
import net from 'node:net';
import { describe, it } from 'node:test';
import {
  Cs2Console,
  MAX_CONSOLE_OUTPUT_BYTES,
  buildObserverStepCommand,
  buildSpecPlayerCommand,
  sanitizePlayerName,
} from '../src/telnet';

describe('sanitizePlayerName', () => {
  it('strips quotes, newlines, and control characters', () => {
    assert.equal(sanitizePlayerName('xfl0ud'), 'xfl0ud');
    assert.equal(sanitizePlayerName('a"b'), 'a b');
    assert.equal(sanitizePlayerName('a\nb\r\nc'), 'a b c');
    assert.equal(sanitizePlayerName('  spaced   name  '), 'spaced name');
    assert.equal(sanitizePlayerName('a;b\\c'), 'a b c');
    assert.equal(sanitizePlayerName('a\tb\u0000c\u2028d'), 'a b c d');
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

describe('Cs2Console limits', () => {
  it('terminates and rejects when console output exceeds the byte cap', async () => {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.end(Buffer.alloc(MAX_CONSOLE_OUTPUT_BYTES + 1, 0x61));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as net.AddressInfo;
    try {
      const consoleClient = new Cs2Console('127.0.0.1', address.port, 1000);
      await assert.rejects(() => consoleClient.send('status'), /exceeded/);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
