import net from 'node:net';

/**
 * CS2 remote console (netcon).
 *
 * Launch the game (or a demo client) with `-netconport 2020` and the HUD can
 * drive the observer over TCP: focus a player, or step through the roster.
 * Disabled by default only when `CS2_CONSOLE=off`; connection failures are
 * reported to the control room instead of breaking anything.
 */

export const OBSERVER_COMMANDS = {
  next: 'spec_nextplayer',
  prev: 'spec_prevplayer',
} as const;

export type ObserverStep = keyof typeof OBSERVER_COMMANDS;

/** Console-safe player name: no quotes, separators, newlines, bounded length. */
export function sanitizePlayerName(name: string): string {
  return name
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ')
    .replace(/[";\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
}

export function buildSpecPlayerCommand(name: string): string {
  const safe = sanitizePlayerName(name);
  if (!safe) throw new Error('Player name is empty');
  return `spec_player "${safe}"`;
}

export function buildObserverStepCommand(step: ObserverStep): string {
  return OBSERVER_COMMANDS[step];
}

const IDLE_AFTER_OUTPUT_MS = 250;
const DEFAULT_TIMEOUT_MS = 1500;
export const MAX_CONSOLE_OUTPUT_BYTES = 64 * 1024;

export class Cs2Console {
  constructor(
    readonly host: string,
    readonly port: number,
    private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
  ) {}

  /**
   * Send one console line and collect whatever the game echoes back.
   * Resolves on close, idle or timeout; rejects only when connecting fails.
   */
  send(command: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      socket.setEncoding('utf8');

      let output = '';
      let outputBytes = 0;
      let settled = false;
      let connected = false;
      let idleTimer: NodeJS.Timeout | null = null;

      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (idleTimer) clearTimeout(idleTimer);
        clearTimeout(totalTimer);
        socket.removeAllListeners();
        socket.destroy();
        if (error) reject(error);
        else resolve(output.trim());
      };

      const totalTimer = setTimeout(() => {
        if (connected) finish();
        else finish(new Error(`CS2 console did not respond at ${this.host}:${this.port}`));
      }, this.timeoutMs);
      totalTimer.unref();

      socket.on('connect', () => {
        connected = true;
        socket.write(`${command}\n`);
      });

      socket.on('data', (chunk) => {
        outputBytes += Buffer.byteLength(chunk, 'utf8');
        if (outputBytes > MAX_CONSOLE_OUTPUT_BYTES) {
          finish(
            new Error(
              `CS2 console output exceeded ${MAX_CONSOLE_OUTPUT_BYTES} bytes`,
            ),
          );
          return;
        }
        output += chunk;
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => finish(), IDLE_AFTER_OUTPUT_MS);
        idleTimer.unref();
      });

      socket.on('error', (error) => finish(error));
      socket.on('close', () => finish());
    });
  }
}

export interface ConsoleConfig {
  host: string;
  port: number;
}

export function consoleConfigFromEnv(): ConsoleConfig | null {
  if (process.env.CS2_CONSOLE === 'off') return null;
  return {
    host: process.env.CS2_CONSOLE_HOST ?? '127.0.0.1',
    port: Number(process.env.CS2_CONSOLE_PORT ?? 2020),
  };
}
