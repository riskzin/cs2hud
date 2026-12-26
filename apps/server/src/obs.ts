import { createHash } from 'node:crypto';
import WebSocket from 'ws';

/**
 * Minimal obs-websocket v5 client.
 *
 * Only the pieces the HUD needs: identify (with optional auth), list scenes,
 * switch the program scene and follow scene-change events. Reconnects in the
 * background so the control room can show "offline" without the server dying.
 */

export interface ObsStatus {
  configured: boolean;
  connected: boolean;
  url: string;
  scenes: string[];
  currentScene: string | null;
  error: string | null;
}

interface PendingRequest {
  resolve: (value: Record<string, any>) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

const REQUEST_TIMEOUT_MS = 5000;
const RECONNECT_DELAY_MS = 4000;

function sha256Base64(value: string): string {
  return createHash('sha256').update(value).digest('base64');
}

/** obs-websocket v5 auth: base64(sha256(base64(sha256(password + salt)) + challenge)). */
export function obsAuthString(
  password: string,
  salt: string,
  challenge: string,
): string {
  return sha256Base64(sha256Base64(password + salt) + challenge);
}

export class ObsClient {
  private socket: WebSocket | null = null;
  private pending = new Map<string, PendingRequest>();
  private scenes: string[] = [];
  private currentScene: string | null = null;
  private error: string | null = null;
  private connected = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private requestCounter = 0;

  constructor(
    private readonly url: string,
    private readonly password: string = '',
  ) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.failPending(new Error('OBS client stopped'));
    this.socket?.close();
    this.socket = null;
    this.connected = false;
  }

  status(): ObsStatus {
    return {
      configured: true,
      connected: this.connected,
      url: this.url,
      scenes: [...this.scenes],
      currentScene: this.currentScene,
      error: this.error,
    };
  }

  async setScene(sceneName: string): Promise<void> {
    await this.request('SetCurrentProgramScene', { sceneName });
    this.currentScene = sceneName;
  }

  private connect(): void {
    if (this.stopped) return;

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch (cause) {
      this.error = cause instanceof Error ? cause.message : 'Invalid OBS URL';
      this.scheduleReconnect();
      return;
    }

    this.socket = socket;

    socket.on('message', (data) => this.onMessage(String(data)));

    socket.on('error', (cause) => {
      // 'close' follows and schedules the reconnect; keep the reason for the UI.
      this.error = cause instanceof Error ? cause.message : String(cause);
    });

    socket.on('close', () => {
      if (this.socket === socket) this.socket = null;
      this.connected = false;
      this.failPending(new Error('OBS connection closed'));
      this.scheduleReconnect();
    });

    socket.on('open', () => {
      this.error = null;
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, RECONNECT_DELAY_MS);
    this.reconnectTimer.unref();
  }

  private onMessage(raw: string): void {
    let frame: Record<string, any>;
    try {
      frame = JSON.parse(raw);
    } catch {
      return;
    }

    switch (frame.op) {
      case 0: {
        const authentication = frame.d?.authentication as
          | { challenge: string; salt: string }
          | undefined;
        const identify: Record<string, unknown> = { rpcVersion: 1 };
        if (authentication) {
          if (!this.password) {
            this.error =
              'OBS requires a password; set OBS_WS_PASSWORD to connect';
            this.socket?.close();
            return;
          }
          identify.authentication = obsAuthString(
            this.password,
            authentication.salt,
            authentication.challenge,
          );
        }
        this.send({ op: 1, d: identify });
        return;
      }

      case 2: {
        this.connected = true;
        this.error = null;
        void this.refreshScenes();
        return;
      }

      case 5: {
        const eventType = frame.d?.eventType;
        if (eventType === 'CurrentProgramSceneChanged') {
          this.currentScene = frame.d?.eventData?.sceneName ?? null;
        }
        return;
      }

      case 7: {
        const requestId = frame.d?.requestId;
        const pending = requestId ? this.pending.get(requestId) : undefined;
        if (!pending) return;
        this.pending.delete(requestId);
        clearTimeout(pending.timer);

        const status = frame.d?.requestStatus ?? {};
        if (status.result) {
          pending.resolve(frame.d?.responseData ?? {});
        } else {
          pending.reject(
            new Error(
              status.comment || `OBS request failed (code ${status.code})`,
            ),
          );
        }
        return;
      }

      default:
        return;
    }
  }

  private send(frame: Record<string, unknown>): boolean {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(frame));
      return true;
    }
    return false;
  }

  private request(
    requestType: string,
    requestData?: Record<string, unknown>,
  ): Promise<Record<string, any>> {
    if (!this.connected) {
      return Promise.reject(new Error('OBS WebSocket is not connected'));
    }

    const requestId = `hud-${++this.requestCounter}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`OBS request timed out: ${requestType}`));
      }, REQUEST_TIMEOUT_MS);

      this.pending.set(requestId, { resolve, reject, timer });
      const sent = this.send({
        op: 6,
        d: {
          requestType,
          requestId,
          ...(requestData ? { requestData } : {}),
        },
      });
      if (!sent) {
        // The socket closed between the connected check and the send; fail
        // fast instead of waiting for the timeout.
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(new Error('OBS WebSocket is not connected'));
      }
    });
  }

  private failPending(error: Error): void {
    for (const [requestId, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(requestId);
    }
  }

  private async refreshScenes(): Promise<void> {
    try {
      const data = await this.request('GetSceneList');
      const scenes = Array.isArray(data.scenes) ? data.scenes : [];
      this.scenes = scenes
        .slice()
        .sort((a: any, b: any) => (a.sceneIndex ?? 0) - (b.sceneIndex ?? 0))
        .map((scene: any) => String(scene.sceneName));
      this.currentScene = data.currentProgramSceneName ?? this.currentScene;
    } catch (cause) {
      this.error = cause instanceof Error ? cause.message : 'Scene list failed';
    }
  }
}

export function createObsClientFromEnv(): ObsClient | null {
  const url = process.env.OBS_WS_URL ?? 'ws://127.0.0.1:4455';
  if (url === 'off' || url === '') return null;
  return new ObsClient(url, process.env.OBS_WS_PASSWORD ?? '');
}
