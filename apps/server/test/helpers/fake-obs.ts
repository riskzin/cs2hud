import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

/**
 * In-process fake obs-websocket v5 server for tests.
 *
 * Mirrors real OBS behaviour where it matters: scenes are returned
 * bottom -> top (sceneIndex 0 = bottom of the dock), scene items are resolved
 * by numeric sceneItemId, unknown resources fail with code 600, and auth uses
 * the SHA-256 challenge/salt algorithm.
 */

const sha = (value: string) =>
  createHash('sha256').update(value).digest('base64');

interface FakeItem {
  id: number;
  name: string;
  enabled: boolean;
}

interface FakeRequestRecord {
  requestType: string;
  requestData?: Record<string, any>;
}

export class FakeObsServer {
  readonly requests: FakeRequestRecord[] = [];
  readonly batches: Array<{
    requests: any[];
    haltOnFailure: boolean;
    executionType: number;
  }> = [];
  identifies: Array<Record<string, any>> = [];

  /** Scenes in OBS dock order (top -> bottom). */
  scenes = ['01 Pre-show', '02 Draft + Veto', '03 Map 1', '06 Timeout'];
  currentScene = '01 Pre-show';
  previewScene: string | null = null;
  studioMode = false;
  items: Record<string, FakeItem[]> = {
    '03 Map 1': [
      { id: 1, name: 'CG - Live HUD', enabled: true },
      { id: 2, name: 'CG - Lower Third', enabled: false },
    ],
  };
  inputs = [
    {
      inputName: 'CG - Live HUD',
      inputKind: 'browser_source',
      unversionedInputKind: 'browser_source',
    },
  ];

  private wss: WebSocketServer | null = null;
  private clients = new Set<WebSocket>();
  private readonly challenge = 'challenge456';
  private readonly salt = 'salt123';

  constructor(private readonly opts: { password?: string } = {}) {}

  async start(): Promise<string> {
    this.wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => this.wss!.once('listening', resolve));
    this.wss.on('connection', (socket) => {
      this.clients.add(socket);
      let authed = false;
      socket.on('close', () => this.clients.delete(socket));
      socket.send(
        JSON.stringify({
          op: 0,
          d: {
            obsStudioVersion: '33.0.3',
            obsWebSocketVersion: '5.5.2',
            rpcVersion: 1,
            ...(this.opts.password
              ? {
                  authentication: {
                    challenge: this.challenge,
                    salt: this.salt,
                  },
                }
              : {}),
          },
        }),
      );
      socket.on('message', (raw) => {
        let frame: any;
        try {
          frame = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (frame.op === 1) {
          this.identifies.push(frame.d);
          if (frame.d?.rpcVersion !== 1) {
            socket.close(4010, 'Unsupported RpcVersion');
            return;
          }
          if (
            this.opts.password &&
            frame.d?.authentication !==
              sha(sha(this.opts.password + this.salt) + this.challenge)
          ) {
            socket.close(4009, 'Authentication failed');
            return;
          }
          authed = true;
          socket.send(
            JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }),
          );
          return;
        }
        if (!authed) {
          socket.close(4007, 'Not identified');
          return;
        }
        if (frame.op === 6) {
          const d = frame.d;
          this.requests.push({
            requestType: d.requestType,
            requestData: d.requestData,
          });
          const result = this.handle(d.requestType, d.requestData ?? {});
          socket.send(
            JSON.stringify({
              op: 7,
              d: {
                requestType: d.requestType,
                requestId: d.requestId,
                ...result,
              },
            }),
          );
          return;
        }
        if (frame.op === 8) {
          this.batches.push({
            requests: frame.d.requests,
            haltOnFailure: Boolean(frame.d.haltOnFailure),
            executionType: Number(frame.d.executionType ?? 0),
          });
          const results: any[] = [];
          for (const request of frame.d.requests) {
            this.requests.push({
              requestType: request.requestType,
              requestData: request.requestData,
            });
            const result = this.handle(
              request.requestType,
              request.requestData ?? {},
            );
            results.push({
              requestType: request.requestType,
              ...(request.requestId ? { requestId: request.requestId } : {}),
              ...result,
            });
            if (!result.requestStatus.result && frame.d.haltOnFailure) break;
          }
          socket.send(
            JSON.stringify({
              op: 9,
              d: { requestId: frame.d.requestId, results },
            }),
          );
        }
      });
    });
    const { port } = this.wss.address() as AddressInfo;
    return `ws://127.0.0.1:${port}`;
  }

  async stop(): Promise<void> {
    for (const client of this.clients) client.terminate();
    this.clients.clear();
    if (!this.wss) return;
    await new Promise<void>((resolve) => this.wss!.close(() => resolve()));
    this.wss = null;
  }

  emitEvent(
    eventType: string,
    eventData: Record<string, unknown>,
    eventIntent = 4,
  ): void {
    for (const client of this.clients) {
      if (client.readyState === 1) {
        client.send(
          JSON.stringify({ op: 5, d: { eventType, eventIntent, eventData } }),
        );
      }
    }
  }

  /** Force-close every connected client (simulates OBS restart/close). */
  dropClients(code = 1006, reason = ''): void {
    for (const client of this.clients) {
      if (code === 1006) client.terminate();
      else client.close(code, reason);
    }
  }

  private handle(
    type: string,
    data: Record<string, any>,
  ): { requestStatus: any; responseData?: any } {
    const ok = (responseData: any = {}) => ({
      requestStatus: { result: true, code: 100 },
      responseData,
    });
    const fail = (code: number, comment: string) => ({
      requestStatus: { result: false, code, comment },
    });

    switch (type) {
      case 'GetVersion':
        return ok({
          obsVersion: '33.0.3',
          obsWebSocketVersion: '5.5.2',
          rpcVersion: 1,
          availableRequests: [
            'GetSceneList',
            'SetSceneItemEnabled',
            'PressInputPropertiesButton',
          ],
          supportedImageFormats: ['png'],
          platform: 'windows',
          platformDescription: 'Windows 11',
        });
      case 'GetSceneList':
        return ok({
          currentProgramSceneName: this.currentScene,
          currentProgramSceneUuid: `u-${this.currentScene}`,
          currentPreviewSceneName: this.studioMode ? this.previewScene : null,
          currentPreviewSceneUuid: null,
          // Real OBS returns scenes bottom -> top (sceneIndex 0 = bottom).
          scenes: [...this.scenes]
            .reverse()
            .map((name, index) => ({
              sceneName: name,
              sceneIndex: index,
              sceneUuid: `u-${name}`,
            })),
        });
      case 'SetCurrentProgramScene':
        if (!this.scenes.includes(data.sceneName)) {
          return fail(600, `Scene "${data.sceneName}" not found`);
        }
        this.currentScene = data.sceneName;
        return ok();
      case 'GetStudioModeEnabled':
        return ok({ studioModeEnabled: this.studioMode });
      case 'SetStudioModeEnabled':
        this.studioMode = Boolean(data.studioModeEnabled);
        return ok();
      case 'GetCurrentPreviewScene':
        return this.studioMode
          ? ok({ sceneName: this.previewScene, sceneUuid: null })
          : fail(506, 'Studio mode is not active');
      case 'SetCurrentPreviewScene':
        if (!this.studioMode) return fail(506, 'Studio mode is not active');
        this.previewScene = data.sceneName;
        return ok();
      case 'TriggerStudioModeTransition':
        if (!this.studioMode) return fail(506, 'Studio mode is not active');
        this.currentScene = this.previewScene ?? this.currentScene;
        return ok();
      case 'GetSceneItemList': {
        if (!this.scenes.includes(data.sceneName)) {
          return fail(600, 'Scene not found');
        }
        const list = this.items[data.sceneName] ?? [];
        return ok({
          sceneItems: list.map((item, index) => ({
            sceneItemId: item.id,
            sceneItemIndex: index,
            sceneItemEnabled: item.enabled,
            sceneItemLocked: false,
            sourceName: item.name,
            sourceUuid: `src-${item.name}`,
            sourceType: 'OBS_SOURCE_TYPE_INPUT',
            inputKind: 'browser_source',
            isGroup: null,
          })),
        });
      }
      case 'SetSceneItemEnabled': {
        if (!this.scenes.includes(data.sceneName)) {
          return fail(600, 'Scene not found');
        }
        const item = (this.items[data.sceneName] ?? []).find(
          (entry) => entry.id === data.sceneItemId,
        );
        if (!item) return fail(600, 'Scene item not found');
        item.enabled = Boolean(data.sceneItemEnabled);
        return ok();
      }
      case 'GetInputList':
        return ok({ inputs: this.inputs });
      case 'PressInputPropertiesButton':
        if (
          data.propertyName !== 'refreshnocache' ||
          !this.inputs.some((input) => input.inputName === data.inputName)
        ) {
          return fail(600, 'Button not found');
        }
        return ok();
      case 'GetStreamStatus':
        return ok({
          outputActive: false,
          outputReconnecting: false,
          outputTimecode: '00:00:00',
          outputDuration: 0,
          outputCongestion: 0,
          outputBytes: 0,
          outputSkippedFrames: 0,
          outputTotalFrames: 0,
        });
      case 'GetRecordStatus':
        return ok({
          outputActive: false,
          outputPaused: false,
          outputTimecode: '00:00:00',
          outputDuration: 0,
          outputBytes: 0,
        });
      case 'GetReplayBufferStatus':
        return ok({ outputActive: false });
      default:
        return fail(204, 'Unknown request type');
    }
  }
}
