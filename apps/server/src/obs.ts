import { createHash } from 'node:crypto';
import WebSocket from 'ws';

/**
 * Minimal obs-websocket v5 client.
 *
 * Covers what the HUD needs: identify (with optional auth and explicit event
 * subscriptions), scene list in OBS Scenes-dock order, scene switch, scene
 * item visibility, browser-source refresh, a small RequestBatch helper and
 * background reconnect with exponential backoff.
 */

export interface ObsSceneItem {
  sceneItemId: number;
  /** 0 = bottom layer (OBS renders bottom -> top). */
  sceneItemIndex: number;
  sourceName: string;
  sourceUuid: string | null;
  inputKind: string | null;
  enabled: boolean;
  locked: boolean;
}

export interface ObsInput {
  inputName: string;
  inputKind: string;
  unversionedInputKind: string | null;
}

export interface ObsBatchRequest {
  requestType: string;
  requestData?: Record<string, unknown>;
  requestId?: string;
}

export interface ObsBatchResult {
  requestType: string;
  requestId?: string;
  ok: boolean;
  code: number;
  comment?: string;
  data: Record<string, any>;
}

export interface ObsStatus {
  configured: boolean;
  connected: boolean;
  url: string;
  scenes: string[];
  currentScene: string | null;
  previewScene: string | null;
  studioMode: boolean;
  sceneItems: Record<string, ObsSceneItem[]>;
  inputs: ObsInput[];
  obsStudioVersion: string | null;
  obsWebSocketVersion: string | null;
  negotiatedRpcVersion: number | null;
  error: string | null;
  errorCode: string | null;
}

export interface ObsClientOptions {
  requestTimeoutMs?: number;
  reconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
}

export interface ObsBatchOptions {
  haltOnFailure?: boolean;
  executionType?: 'SerialRealtime' | 'SerialFrame' | 'Parallel';
}

/**
 * EventSubscription bitmask: General | Config | Scenes | Inputs | Outputs |
 * SceneItems | Ui (supported since obs-websocket 5.0.0; excludes
 * high-volume transition/filter/media/vendor stream).
 */
export const OBS_EVENT_SUBSCRIPTIONS = 1231;
export const MAX_OBS_MESSAGE_BYTES = 1024 * 1024;

const EXECUTION_TYPES: Record<NonNullable<ObsBatchOptions['executionType']>, number> = {
  SerialRealtime: 0,
  SerialFrame: 1,
  Parallel: 2,
};

export class ObsRequestError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly comment: string | undefined,
    readonly requestType: string,
  ) {
    super(message);
    this.name = 'ObsRequestError';
  }
}

/** Map an obs-websocket close code to operator-facing text. */
export function obsCloseInfo(
  code: number,
  url: string,
): { error: string; errorCode: string } {
  switch (code) {
    case 4009:
      return {
        error:
          'OBS rejected the WebSocket password. Copy the password from OBS -> Tools -> WebSocket Server Settings into OBS_WS_PASSWORD and restart the server.',
        errorCode: 'OBS_AUTH',
      };
    case 4010:
      return {
        error:
          'OBS and ChudHUD disagree about the obs-websocket RPC version. Update OBS (28+ ships v5).',
        errorCode: 'OBS_RPC',
      };
    case 1006:
      return {
        error: `No OBS WebSocket at ${url}. Enable it in OBS -> Tools -> WebSocket Server Settings. (OBS Safe Mode does not start the WebSocket server.)`,
        errorCode: 'OBS_OFFLINE',
      };
    default:
      return {
        error: `OBS WebSocket closed (code ${code})`,
        errorCode: 'OBS_CLOSED',
      };
  }
}

/** Next reconnect delay: doubles and caps at maxReconnectDelayMs. */
export function nextReconnectDelay(
  currentDelayMs: number,
  initialDelayMs: number,
  maxDelayMs: number,
): number {
  return Math.min(
    maxDelayMs,
    Math.max(currentDelayMs * 2, initialDelayMs),
  );
}

interface PendingRequest {
  resolve: (value: Record<string, any>) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
  requestType: string;
}

interface PendingBatch {
  resolve: (results: ObsBatchResult[]) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

function parseSceneItem(raw: any): ObsSceneItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = Number(raw.sceneItemId);
  if (!Number.isFinite(id)) return null;
  return {
    sceneItemId: id,
    sceneItemIndex: Number.isFinite(Number(raw.sceneItemIndex))
      ? Number(raw.sceneItemIndex)
      : 0,
    sourceName: String(raw.sourceName ?? ''),
    sourceUuid: typeof raw.sourceUuid === 'string' ? raw.sourceUuid : null,
    inputKind: typeof raw.inputKind === 'string' ? raw.inputKind : null,
    enabled: Boolean(raw.sceneItemEnabled),
    locked: Boolean(raw.sceneItemLocked),
  };
}

export class ObsClient {
  private socket: WebSocket | null = null;
  private pending = new Map<string, PendingRequest>();
  private batches = new Map<string, PendingBatch>();
  private scenes: string[] = [];
  private sceneItems = new Map<string, ObsSceneItem[]>();
  private inputs: ObsInput[] = [];
  private currentScene: string | null = null;
  private previewScene: string | null = null;
  private studioMode = false;
  private error: string | null = null;
  private errorCode: string | null = null;
  private connected = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private requestCounter = 0;
  private obsStudioVersion: string | null = null;
  private obsWebSocketVersion: string | null = null;
  private negotiatedRpcVersion: number | null = null;
  private reconnectDelayMs: number;
  private readonly initialReconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly requestTimeoutMs: number;
  private intentionalClose = false;

  constructor(
    private readonly url: string,
    private readonly password: string = '',
    options: ObsClientOptions = {},
  ) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? 5000;
    this.initialReconnectDelayMs = options.reconnectDelayMs ?? 1000;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? 10_000;
    this.reconnectDelayMs = this.initialReconnectDelayMs;
  }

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
      previewScene: this.previewScene,
      studioMode: this.studioMode,
      sceneItems: Object.fromEntries(
        [...this.sceneItems.entries()].map(([scene, items]) => [
          scene,
          items.map((item) => ({ ...item })),
        ]),
      ),
      inputs: this.inputs.map((input) => ({ ...input })),
      obsStudioVersion: this.obsStudioVersion,
      obsWebSocketVersion: this.obsWebSocketVersion,
      negotiatedRpcVersion: this.negotiatedRpcVersion,
      error: this.error,
      errorCode: this.errorCode,
    };
  }

  async setScene(sceneName: string): Promise<void> {
    await this.request('SetCurrentProgramScene', { sceneName });
    this.currentScene = sceneName;
  }

  /** Fetch scene items for one scene (bottom -> top, index 0 = bottom). */
  async getSceneItems(sceneName: string): Promise<ObsSceneItem[]> {
    const data = await this.request('GetSceneItemList', { sceneName });
    const rawItems = Array.isArray(data.sceneItems) ? data.sceneItems : [];
    const items = rawItems
      .map(parseSceneItem)
      .filter((item: ObsSceneItem | null): item is ObsSceneItem => item !== null)
      .sort((a, b) => a.sceneItemIndex - b.sceneItemIndex);
    this.sceneItems.set(sceneName, items);
    return items.map((item) => ({ ...item }));
  }

  /**
   * Show/hide a source in a scene by source name, resolving the numeric
   * sceneItemId from OBS (never using sceneItemIndex or a stale id blindly).
   */
  async setSceneItemEnabled(
    sceneName: string,
    sourceName: string,
    enabled: boolean,
  ): Promise<ObsSceneItem> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      // Always refresh immediately before mutation: OBS assigns a new numeric
      // sceneItemId when a source is removed and recreated with the same name.
      const items = await this.getSceneItems(sceneName);
      const item = items.find((entry) => entry.sourceName === sourceName);
      if (!item) {
        throw new ObsRequestError(
          `Scene item "${sourceName}" was not found in scene "${sceneName}"`,
          600,
          undefined,
          'SetSceneItemEnabled',
        );
      }

      try {
        await this.request('SetSceneItemEnabled', {
          sceneName,
          sceneItemId: item.sceneItemId,
          sceneItemEnabled: enabled,
        });
      } catch (error) {
        if (
          attempt === 0 &&
          error instanceof ObsRequestError &&
          error.code === 600
        ) {
          continue;
        }
        throw error;
      }
      const cached = this.sceneItems
        .get(sceneName)
        ?.find((entry) => entry.sceneItemId === item.sceneItemId);
      if (cached) cached.enabled = enabled;
      return { ...item, enabled };
    }
    throw new ObsRequestError(
      `Scene item "${sourceName}" changed during update in scene "${sceneName}"`,
      600,
      undefined,
      'SetSceneItemEnabled',
    );
  }

  /** Press the browser-source "Refresh cache of current page" button. */
  async refreshInput(inputName: string): Promise<void> {
    await this.request('PressInputPropertiesButton', {
      inputName,
      propertyName: 'refreshnocache',
    });
  }

  async requestBatch(
    requests: ObsBatchRequest[],
    options: ObsBatchOptions = {},
  ): Promise<ObsBatchResult[]> {
    if (!this.connected) {
      throw new Error('OBS WebSocket is not connected');
    }

    const requestId = `hud-batch-${++this.requestCounter}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.batches.delete(requestId);
        reject(new Error('OBS request batch timed out'));
      }, this.requestTimeoutMs);

      this.batches.set(requestId, { resolve, reject, timer });
      const sent = this.send({
        op: 8,
        d: {
          requestId,
          haltOnFailure: options.haltOnFailure ?? false,
          executionType:
            EXECUTION_TYPES[options.executionType ?? 'SerialRealtime'],
          requests: requests.map((request) => ({
            requestType: request.requestType,
            ...(request.requestId ? { requestId: request.requestId } : {}),
            ...(request.requestData ? { requestData: request.requestData } : {}),
          })),
        },
      });
      if (!sent) {
        clearTimeout(timer);
        this.batches.delete(requestId);
        reject(new Error('OBS WebSocket is not connected'));
      }
    });
  }

  private connect(): void {
    if (this.stopped) return;

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url, {
        maxPayload: MAX_OBS_MESSAGE_BYTES,
        handshakeTimeout: this.requestTimeoutMs,
      });
    } catch (cause) {
      this.error = cause instanceof Error ? cause.message : 'Invalid OBS URL';
      this.errorCode = 'OBS_OFFLINE';
      this.scheduleReconnect();
      return;
    }

    this.socket = socket;
    this.intentionalClose = false;

    socket.on('message', (data) => this.onMessage(String(data)));

    socket.on('error', (cause) => {
      // 'close' follows and schedules the reconnect; keep the reason for the UI.
      const message = cause instanceof Error ? cause.message : String(cause);
      if (!this.error) {
        this.error = message;
        this.errorCode = 'OBS_OFFLINE';
      }
    });

    socket.on('close', (code) => {
      if (this.socket === socket) this.socket = null;
      this.connected = false;
      this.sceneItems.clear();
      this.previewScene = null;
      this.failPending(new Error('OBS connection closed'));

      if (!this.stopped) {
        if (!this.intentionalClose) {
          const info = obsCloseInfo(code, this.url);
          this.error = info.error;
          this.errorCode = info.errorCode;
        }
        this.intentionalClose = false;
        this.scheduleReconnect();
      }
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = nextReconnectDelay(
      this.reconnectDelayMs,
      this.initialReconnectDelayMs,
      this.maxReconnectDelayMs,
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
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
        // Hello
        if (typeof frame.d?.obsStudioVersion === 'string') {
          this.obsStudioVersion = frame.d.obsStudioVersion;
        }
        if (typeof frame.d?.obsWebSocketVersion === 'string') {
          this.obsWebSocketVersion = frame.d.obsWebSocketVersion;
        }

        const authentication = frame.d?.authentication as
          | { challenge: string; salt: string }
          | undefined;
        const identify: Record<string, unknown> = {
          rpcVersion: 1,
          eventSubscriptions: OBS_EVENT_SUBSCRIPTIONS,
        };
        if (authentication) {
          if (!this.password) {
            this.error =
              'OBS requires a password; set OBS_WS_PASSWORD to connect';
            this.errorCode = 'OBS_AUTH';
            this.intentionalClose = true;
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
        // Identified
        this.connected = true;
        this.error = null;
        this.errorCode = null;
        this.reconnectDelayMs = this.initialReconnectDelayMs;
        const negotiated = Number(frame.d?.negotiatedRpcVersion);
        this.negotiatedRpcVersion = Number.isFinite(negotiated)
          ? negotiated
          : 1;
        void this.hydrate();
        return;
      }

      case 5: {
        this.onEvent(
          String(frame.d?.eventType ?? ''),
          (frame.d?.eventData ?? {}) as Record<string, any>,
        );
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
          pending.resolve((frame.d?.responseData ?? {}) as Record<string, any>);
        } else {
          const code = Number(status.code ?? 0);
          const comment =
            typeof status.comment === 'string' && status.comment
              ? status.comment
              : undefined;
          const requestType = String(
            frame.d?.requestType ?? pending.requestType,
          );
          pending.reject(
            new ObsRequestError(
              comment
                ? `${requestType}: ${comment}`
                : `${requestType} failed (OBS code ${code})`,
              code,
              comment,
              requestType,
            ),
          );
        }
        return;
      }

      case 9: {
        const requestId = frame.d?.requestId;
        const pending = requestId ? this.batches.get(requestId) : undefined;
        if (!pending) return;
        this.batches.delete(requestId);
        clearTimeout(pending.timer);

        const results: ObsBatchResult[] = Array.isArray(frame.d?.results)
          ? frame.d.results.map((entry: Record<string, any>) => {
              const status = entry?.requestStatus ?? {};
              const comment =
                typeof status.comment === 'string' && status.comment
                  ? status.comment
                  : undefined;
              return {
                requestType: String(entry?.requestType ?? ''),
                ...(typeof entry?.requestId === 'string'
                  ? { requestId: entry.requestId }
                  : {}),
                ok: Boolean(status.result),
                code: Number(status.code ?? 0),
                ...(comment ? { comment } : {}),
                data: (entry?.responseData ?? {}) as Record<string, any>,
              };
            })
          : [];
        pending.resolve(results);
        return;
      }

      default:
        return;
    }
  }

  private onEvent(eventType: string, data: Record<string, any>): void {
    switch (eventType) {
      case 'CurrentProgramSceneChanged':
        if (typeof data.sceneName === 'string') {
          this.currentScene = data.sceneName;
        }
        return;
      case 'CurrentPreviewSceneChanged':
        if (typeof data.sceneName === 'string') {
          this.previewScene = data.sceneName;
        }
        return;
      case 'StudioModeStateChanged':
        this.studioMode = Boolean(data.studioModeEnabled);
        if (!this.studioMode) this.previewScene = null;
        return;
      case 'SceneItemEnableStateChanged': {
        const sceneName = typeof data.sceneName === 'string' ? data.sceneName : '';
        const items = this.sceneItems.get(sceneName);
        const item = items?.find(
          (entry) => entry.sceneItemId === Number(data.sceneItemId),
        );
        if (item) item.enabled = Boolean(data.sceneItemEnabled);
        return;
      }
      case 'SceneListChanged':
      case 'SceneCreated':
      case 'SceneRemoved':
      case 'SceneNameChanged': {
        if (eventType === 'SceneNameChanged') this.sceneItems.clear();
        void this.refreshScenes().catch(() => undefined);
        return;
      }
      case 'SceneItemCreated':
      case 'SceneItemRemoved':
      case 'SceneItemListReindexed': {
        const sceneName = typeof data.sceneName === 'string' ? data.sceneName : '';
        if (!sceneName) return;
        this.sceneItems.delete(sceneName);
        void this.getSceneItems(sceneName).catch(() => undefined);
        return;
      }
      case 'InputCreated':
      case 'InputRemoved':
      case 'InputNameChanged':
        void this.refreshInputs().catch(() => undefined);
        return;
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

  private request<T = Record<string, any>>(
    requestType: string,
    requestData?: Record<string, unknown>,
  ): Promise<T> {
    if (!this.connected) {
      return Promise.reject(new Error('OBS WebSocket is not connected'));
    }

    const requestId = `hud-${++this.requestCounter}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`OBS request timed out: ${requestType}`));
      }, this.requestTimeoutMs);

      this.pending.set(requestId, {
        resolve: resolve as (value: Record<string, any>) => void,
        reject,
        timer,
        requestType,
      });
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
    for (const [requestId, pending] of this.batches) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.batches.delete(requestId);
    }
  }

  private async hydrate(): Promise<void> {
    if (!this.connected) return;
    await Promise.allSettled([
      this.refreshVersion(),
      this.refreshScenes(),
      this.refreshInputs(),
      this.refreshStudio(),
    ]);
    await Promise.allSettled(
      [...this.scenes].map((sceneName) =>
        this.getSceneItems(sceneName).catch(() => undefined),
      ),
    );
  }

  private async refreshVersion(): Promise<void> {
    try {
      const data = await this.request('GetVersion');
      if (typeof data.obsVersion === 'string') {
        this.obsStudioVersion = data.obsVersion;
      }
      if (typeof data.obsWebSocketVersion === 'string') {
        this.obsWebSocketVersion = data.obsWebSocketVersion;
      }
      if (Number.isFinite(Number(data.rpcVersion)) && this.negotiatedRpcVersion === null) {
        this.negotiatedRpcVersion = Number(data.rpcVersion);
      }
    } catch {
      // Version details are best-effort; Hello already carries the versions.
    }
  }

  private async refreshScenes(): Promise<void> {
    const data = await this.request('GetSceneList');
    const rawScenes = Array.isArray(data.scenes) ? data.scenes : [];
    // OBS returns scenes bottom -> top (sceneIndex 0 = bottom of the dock);
    // sort descending so scenes[] is dock order (top -> bottom), matching
    // hotkeys 1..9 in the control room.
    const entries = rawScenes
      .map((scene: any, position: number) => ({
        name: String(scene?.sceneName ?? ''),
        index: Number.isFinite(Number(scene?.sceneIndex))
          ? Number(scene.sceneIndex)
          : position,
      }))
      .filter((entry) => entry.name);
    entries.sort((a, b) => b.index - a.index || a.name.localeCompare(b.name));
    this.scenes = entries.map((entry) => entry.name);
    for (const sceneName of [...this.sceneItems.keys()]) {
      if (!this.scenes.includes(sceneName)) this.sceneItems.delete(sceneName);
    }
    if (typeof data.currentProgramSceneName === 'string') {
      this.currentScene = data.currentProgramSceneName;
    }
    this.previewScene =
      typeof data.currentPreviewSceneName === 'string'
        ? data.currentPreviewSceneName
        : null;
  }

  private async refreshInputs(): Promise<void> {
    const data = await this.request('GetInputList');
    const rawInputs = Array.isArray(data.inputs) ? data.inputs : [];
    this.inputs = rawInputs
      .filter((input: any) => input && typeof input.inputName === 'string')
      .map((input: any) => ({
        inputName: String(input.inputName),
        inputKind: String(input.inputKind ?? ''),
        unversionedInputKind:
          typeof input.unversionedInputKind === 'string'
            ? input.unversionedInputKind
            : null,
      }));
  }

  private async refreshStudio(): Promise<void> {
    const data = await this.request('GetStudioModeEnabled');
    this.studioMode = Boolean(data.studioModeEnabled);
    if (this.studioMode) {
      try {
        const preview = await this.request('GetCurrentPreviewScene');
        this.previewScene =
          typeof preview.sceneName === 'string'
            ? preview.sceneName
            : this.previewScene;
      } catch {
        // GetCurrentPreviewScene returns 506 when studio mode is not active.
      }
    } else {
      this.previewScene = null;
    }
  }
}

export function obsAuthString(
  password: string,
  salt: string,
  challenge: string,
): string {
  return sha256Base64(sha256Base64(password + salt) + challenge);
}

function sha256Base64(value: string): string {
  return createHash('sha256').update(value).digest('base64');
}

export function createObsClientFromEnv(): ObsClient | null {
  const url = process.env.OBS_WS_URL ?? 'ws://127.0.0.1:4455';
  if (url === 'off' || url === '') return null;
  return new ObsClient(url, process.env.OBS_WS_PASSWORD ?? '');
}
