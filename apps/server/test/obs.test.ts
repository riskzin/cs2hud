import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  ObsClient,
  ObsRequestError,
  OBS_EVENT_SUBSCRIPTIONS,
  nextReconnectDelay,
  obsAuthString,
  obsCloseInfo,
} from '../src/obs';
import { FakeObsServer } from './helpers/fake-obs';

const sha = (value: string) =>
  createHash('sha256').update(value).digest('base64');

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(
  check: () => T | undefined | false | null,
  timeoutMs = 2000,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() - start > timeoutMs) {
      throw new Error('timed out waiting for condition');
    }
    await wait(5);
  }
}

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

describe('OBS close-code and reconnect helpers', () => {
  it('maps close codes to actionable operator messages', () => {
    assert.equal(obsCloseInfo(4009, 'ws://x').errorCode, 'OBS_AUTH');
    assert.match(obsCloseInfo(4009, 'ws://x').error, /OBS_WS_PASSWORD/);
    assert.equal(obsCloseInfo(4010, 'ws://x').errorCode, 'OBS_RPC');
    assert.match(obsCloseInfo(4010, 'ws://x').error, /RPC version/);
    const offline = obsCloseInfo(1006, 'ws://127.0.0.1:4455');
    assert.equal(offline.errorCode, 'OBS_OFFLINE');
    assert.match(offline.error, /No OBS WebSocket at ws:\/\/127\.0\.0\.1:4455/);
    assert.equal(obsCloseInfo(4007, 'ws://x').errorCode, 'OBS_CLOSED');
  });

  it('backs off exponentially up to the cap', () => {
    assert.equal(nextReconnectDelay(20, 20, 160), 40);
    assert.equal(nextReconnectDelay(40, 20, 160), 80);
    assert.equal(nextReconnectDelay(80, 20, 160), 160);
    assert.equal(nextReconnectDelay(160, 20, 160), 160);
  });
});

describe('ObsClient against a fake obs-websocket v5 server', () => {
  it('identifies with explicit subscriptions and hydrates version, scenes, items and inputs', async () => {
    const fake = new FakeObsServer();
    const url = await fake.start();
    const client = new ObsClient(url, '', {
      requestTimeoutMs: 800,
      reconnectDelayMs: 30,
      maxReconnectDelayMs: 120,
    });
    client.start();
    try {
      await waitFor(
        () => client.status().connected && client.status().scenes.length > 0,
      );
      await waitFor(() => client.status().sceneItems['03 Map 1']?.length === 2);

      assert.deepEqual(fake.identifies[0], {
        rpcVersion: 1,
        eventSubscriptions: OBS_EVENT_SUBSCRIPTIONS,
      });
      assert.equal(OBS_EVENT_SUBSCRIPTIONS, 1231);

      const status = client.status();
      assert.equal(status.configured, true);
      assert.equal(status.obsStudioVersion, '33.0.3');
      assert.equal(status.obsWebSocketVersion, '5.5.2');
      assert.equal(status.negotiatedRpcVersion, 1);
      assert.equal(status.error, null);
      assert.equal(status.errorCode, null);

      // Raw GetSceneList is bottom -> top; status().scenes must be dock order.
      assert.deepEqual(status.scenes, [
        '01 Pre-show',
        '02 Draft + Veto',
        '03 Map 1',
        '06 Timeout',
      ]);
      assert.equal(status.currentScene, '01 Pre-show');
      assert.equal(status.previewScene, null);
      assert.equal(status.studioMode, false);

      const items = status.sceneItems['03 Map 1'];
      assert.equal(items.length, 2);
      assert.equal(items[0].sourceName, 'CG - Live HUD');
      assert.equal(items[0].sceneItemId, 1);
      assert.equal(items[0].enabled, true);
      assert.equal(items[1].sourceName, 'CG - Lower Third');
      assert.equal(items[1].enabled, false);
      assert.equal(items[1].sceneItemIndex, 1);
      assert.deepEqual(status.inputs, [
        {
          inputName: 'CG - Live HUD',
          inputKind: 'browser_source',
          unversionedInputKind: 'browser_source',
        },
      ]);

      const requested = fake.requests.map((entry) => entry.requestType);
      for (const expected of [
        'GetVersion',
        'GetSceneList',
        'GetInputList',
        'GetStudioModeEnabled',
        'GetSceneItemList',
      ]) {
        assert.ok(requested.includes(expected), expected);
      }
    } finally {
      client.stop();
      await fake.stop();
    }
  });

  it('authenticates with the password and explains auth failures', async () => {
    const fake = new FakeObsServer({ password: 'supersecret' });
    const url = await fake.start();

    const good = new ObsClient(url, 'supersecret', {
      requestTimeoutMs: 800,
      reconnectDelayMs: 50,
      maxReconnectDelayMs: 100,
    });
    good.start();
    try {
      await waitFor(() => good.status().connected);
      assert.equal(
        fake.identifies[0].authentication,
        obsAuthString('supersecret', 'salt123', 'challenge456'),
      );
      assert.equal(fake.identifies[0].eventSubscriptions, 1231);
    } finally {
      good.stop();
    }

    const wrong = new ObsClient(url, 'wrong-password', {
      requestTimeoutMs: 800,
      reconnectDelayMs: 200,
      maxReconnectDelayMs: 400,
    });
    wrong.start();
    try {
      const status = await waitFor(() => {
        const current = wrong.status();
        return current.errorCode === 'OBS_AUTH' ? current : false;
      });
      assert.equal(status.connected, false);
      assert.match(status.error ?? '', /OBS_WS_PASSWORD/);
    } finally {
      wrong.stop();
    }

    const missing = new ObsClient(url, '', {
      requestTimeoutMs: 800,
      reconnectDelayMs: 200,
      maxReconnectDelayMs: 400,
    });
    missing.start();
    try {
      const status = await waitFor(() => {
        const current = missing.status();
        return current.errorCode === 'OBS_AUTH' ? current : false;
      });
      assert.match(status.error ?? '', /OBS_WS_PASSWORD/);
    } finally {
      missing.stop();
      await fake.stop();
    }
  });

  it('switches scenes, follows events and surfaces typed OBS errors', async () => {
    const fake = new FakeObsServer();
    const url = await fake.start();
    const client = new ObsClient(url, '', {
      requestTimeoutMs: 800,
      reconnectDelayMs: 30,
      maxReconnectDelayMs: 120,
    });
    client.start();
    try {
      await waitFor(() => client.status().connected);
      await client.setScene('03 Map 1');
      assert.equal(fake.currentScene, '03 Map 1');
      assert.equal(client.status().currentScene, '03 Map 1');

      await assert.rejects(
        () => client.setScene('No Such Scene'),
        (error: unknown) => {
          assert.ok(error instanceof ObsRequestError);
          assert.equal(error.name, 'ObsRequestError');
          assert.equal(error.code, 600);
          assert.equal(error.requestType, 'SetCurrentProgramScene');
          assert.match(error.message, /not found/);
          return true;
        },
      );

      fake.emitEvent('CurrentProgramSceneChanged', {
        sceneName: '06 Timeout',
      });
      await waitFor(() => client.status().currentScene === '06 Timeout');

      fake.emitEvent('StudioModeStateChanged', { studioModeEnabled: true });
      fake.emitEvent('CurrentPreviewSceneChanged', { sceneName: '03 Map 1' });
      await waitFor(
        () => client.status().studioMode && client.status().previewScene === '03 Map 1',
      );
      fake.emitEvent('StudioModeStateChanged', { studioModeEnabled: false });
      await waitFor(() => !client.status().studioMode);
      assert.equal(client.status().previewScene, null);
    } finally {
      client.stop();
      await fake.stop();
    }
  });

  it('resolves scene items by source name and toggles them by numeric id', async () => {
    const fake = new FakeObsServer();
    const url = await fake.start();
    const client = new ObsClient(url, '', {
      requestTimeoutMs: 800,
      reconnectDelayMs: 30,
      maxReconnectDelayMs: 120,
    });
    client.start();
    try {
      await waitFor(() => client.status().connected);

      const items = await client.getSceneItems('03 Map 1');
      assert.deepEqual(
        items.map((item) => [item.sourceName, item.sceneItemId, item.enabled]),
        [
          ['CG - Live HUD', 1, true],
          ['CG - Lower Third', 2, false],
        ],
      );

      const updated = await client.setSceneItemEnabled(
        '03 Map 1',
        'CG - Lower Third',
        true,
      );
      assert.equal(updated.sceneItemId, 2);
      assert.equal(updated.enabled, true);
      const toggleRequest = fake.requests.find(
        (entry) => entry.requestType === 'SetSceneItemEnabled',
      );
      assert.deepEqual(toggleRequest?.requestData, {
        sceneName: '03 Map 1',
        sceneItemId: 2,
        sceneItemEnabled: true,
      });
      assert.equal(
        client.status().sceneItems['03 Map 1'][1].enabled,
        true,
        'cache updates after a successful toggle',
      );

      // External OBS change reflected through the event.
      fake.emitEvent('SceneItemEnableStateChanged', {
        sceneName: '03 Map 1',
        sceneItemId: 2,
        sceneItemEnabled: false,
      });
      await waitFor(
        () => client.status().sceneItems['03 Map 1'][1].enabled === false,
      );

      await assert.rejects(
        () => client.setSceneItemEnabled('03 Map 1', 'CG - Missing', true),
        (error: unknown) =>
          error instanceof ObsRequestError &&
          error.code === 600 &&
          error.requestType === 'SetSceneItemEnabled',
      );
      await assert.rejects(
        () => client.getSceneItems('No Such Scene'),
        (error: unknown) => error instanceof ObsRequestError && error.code === 600,
      );
    } finally {
      client.stop();
      await fake.stop();
    }
  });

  it('uses fresh numeric scene-item ids after a same-name recreate', async () => {
    const fake = new FakeObsServer();
    const url = await fake.start();
    const client = new ObsClient(url, '', {
      requestTimeoutMs: 800,
      reconnectDelayMs: 30,
      maxReconnectDelayMs: 120,
    });
    client.start();
    try {
      await waitFor(() => client.status().connected);
      await client.getSceneItems('03 Map 1');

      // OBS assigns a new id when the source is removed and recreated.
      fake.items['03 Map 1'][1].id = 22;
      const updated = await client.setSceneItemEnabled(
        '03 Map 1',
        'CG - Lower Third',
        true,
      );
      assert.equal(updated.sceneItemId, 22);
      assert.equal(updated.enabled, true);
      const requests = fake.requests.filter(
        (entry) => entry.requestType === 'SetSceneItemEnabled',
      );
      assert.equal(requests.at(-1)?.requestData?.sceneItemId, 22);

      fake.scenes.push('07 New Scene');
      fake.emitEvent('SceneListChanged', { scenes: [] });
      await waitFor(() => client.status().scenes.includes('07 New Scene'));

      fake.items['03 Map 1'][0].id = 31;
      fake.emitEvent('SceneItemCreated', { sceneName: '03 Map 1' });
      await waitFor(
        () => client.status().sceneItems['03 Map 1']?.[0]?.sceneItemId === 31,
      );
    } finally {
      client.stop();
      await fake.stop();
    }
  });

  it('refreshes a browser input through PressInputPropertiesButton', async () => {
    const fake = new FakeObsServer();
    const url = await fake.start();
    const client = new ObsClient(url, '', {
      requestTimeoutMs: 800,
      reconnectDelayMs: 30,
      maxReconnectDelayMs: 120,
    });
    client.start();
    try {
      await waitFor(() => client.status().connected);
      await client.refreshInput('CG - Live HUD');
      const request = fake.requests.find(
        (entry) => entry.requestType === 'PressInputPropertiesButton',
      );
      assert.deepEqual(request?.requestData, {
        inputName: 'CG - Live HUD',
        propertyName: 'refreshnocache',
      });

      await assert.rejects(
        () => client.refreshInput('CG - Missing'),
        (error: unknown) => error instanceof ObsRequestError && error.code === 600,
      );
    } finally {
      client.stop();
      await fake.stop();
    }
  });

  it('runs RequestBatch serially and reports per-request results', async () => {
    const fake = new FakeObsServer();
    const url = await fake.start();
    const client = new ObsClient(url, '', {
      requestTimeoutMs: 800,
      reconnectDelayMs: 30,
      maxReconnectDelayMs: 120,
    });
    client.start();
    try {
      await waitFor(() => client.status().connected);

      const results = await client.requestBatch(
        [
          { requestType: 'GetVersion' },
          {
            requestType: 'SetSceneItemEnabled',
            requestData: {
              sceneName: '03 Map 1',
              sceneItemId: 1,
              sceneItemEnabled: false,
            },
          },
          { requestType: 'GetStudioModeEnabled' },
        ],
        { haltOnFailure: true },
      );
      assert.equal(results.length, 3);
      assert.ok(results.every((entry) => entry.ok && entry.code === 100));
      assert.equal(fake.batches.length, 1);
      assert.equal(fake.batches[0].haltOnFailure, true);
      assert.equal(fake.batches[0].executionType, 0);
      assert.deepEqual(
        fake.batches[0].requests.map((entry) => entry.requestType),
        ['GetVersion', 'SetSceneItemEnabled', 'GetStudioModeEnabled'],
      );

      // The fake reflects the batch toggle; a fresh fetch sees it.
      const refreshed = await client.getSceneItems('03 Map 1');
      assert.equal(refreshed[0].enabled, false);

      const failed = await client.requestBatch(
        [
          {
            requestType: 'SetSceneItemEnabled',
            requestData: {
              sceneName: 'No Such Scene',
              sceneItemId: 1,
              sceneItemEnabled: true,
            },
          },
          { requestType: 'GetVersion' },
        ],
        { haltOnFailure: true },
      );
      assert.equal(failed.length, 1);
      assert.equal(failed[0].ok, false);
      assert.equal(failed[0].code, 600);
      assert.match(failed[0].comment ?? '', /Scene not found/);
    } finally {
      client.stop();
      await fake.stop();
    }
  });

  it('reconnects with backoff and re-identifies after the socket drops', async () => {
    const fake = new FakeObsServer();
    const url = await fake.start();
    const client = new ObsClient(url, '', {
      requestTimeoutMs: 800,
      reconnectDelayMs: 20,
      maxReconnectDelayMs: 80,
    });
    client.start();
    try {
      await waitFor(() => client.status().connected && fake.identifies.length === 1);
      fake.dropClients(1006);
      await waitFor(() => !client.status().connected);
      await waitFor(
        () => client.status().connected && fake.identifies.length >= 2,
      );
      // Hydration is asynchronous after the Identify exchange; wait for it
      // before asserting the re-fetched scene list.
      await waitFor(() => client.status().scenes.length === 4);
      assert.ok(fake.identifies.length >= 2);
      const status = client.status();
      assert.equal(status.connected, true);
      assert.equal(status.error, null);
      assert.equal(status.errorCode, null);
      assert.deepEqual(status.scenes, [
        '01 Pre-show',
        '02 Draft + Veto',
        '03 Map 1',
        '06 Timeout',
      ]);
    } finally {
      client.stop();
      await fake.stop();
    }
  });

  it('rejects requests while disconnected', async () => {
    const client = new ObsClient('ws://127.0.0.1:1', '', {
      requestTimeoutMs: 100,
    });
    await assert.rejects(() => client.setScene('03 Map 1'), /not connected/);
    await assert.rejects(
      () => client.requestBatch([{ requestType: 'GetVersion' }]),
      /not connected/,
    );
    assert.equal(client.status().configured, true);
    assert.equal(client.status().connected, false);
  });
});
