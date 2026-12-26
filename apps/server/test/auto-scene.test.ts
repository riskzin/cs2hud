import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMockState, type BombState, type HudState } from '@chudhud/shared';
import {
  autoSceneConfigSchema,
  autoSceneEvent,
  resolveAutoScene,
  resolveSceneTarget,
} from '../src/auto-scene';

function makeState(
  overrides: {
    phase?: HudState['phase'];
    bomb?: BombState;
    mapName?: string;
    mapPhase?: string;
  } = {},
): HudState {
  const state = createMockState();
  state.phase = overrides.phase ?? 'live';
  state.bomb = overrides.bomb ?? { state: 'carried', countdown: 0 };
  if (overrides.mapName) state.match.mapName = overrides.mapName;
  if (overrides.mapPhase) state.mapPhase = overrides.mapPhase;
  return state;
}

describe('autoSceneEvent', () => {
  it('ignores the first snapshot and unchanged states', () => {
    const live = makeState();
    assert.equal(autoSceneEvent(null, live), null);
    assert.equal(autoSceneEvent(live, makeState()), null);
  });

  it('classifies phase transitions', () => {
    const freeze = makeState({ phase: 'freezetime' });
    const live = makeState({ phase: 'live' });
    const over = makeState({ phase: 'over' });
    const paused = makeState({ phase: 'paused' });
    const warmup = makeState({ phase: 'warmup' });
    const gameover = makeState({ phase: 'over', mapPhase: 'gameover' });

    assert.equal(autoSceneEvent(freeze, live), 'live');
    assert.equal(autoSceneEvent(live, freeze), 'freezetime');
    assert.equal(autoSceneEvent(live, over), 'roundOver');
    assert.equal(autoSceneEvent(live, paused), 'timeout');
    assert.equal(autoSceneEvent(paused, live), 'live');
    assert.equal(autoSceneEvent(freeze, warmup), 'warmup');
    assert.equal(autoSceneEvent(live, gameover), 'matchOver');
    assert.equal(autoSceneEvent(gameover, gameover), null);
  });

  it('classifies bomb transitions', () => {
    const carried = makeState({ bomb: { state: 'carried', countdown: 0 } });
    const planted = makeState({
      bomb: { state: 'planted', countdown: 20, site: 'A' },
    });
    const defusing = makeState({
      bomb: { state: 'planted', countdown: 12, site: 'A', defusing: true },
    });
    const defused = makeState({ bomb: { state: 'defused', countdown: 0 } });

    assert.equal(autoSceneEvent(carried, planted), 'bombPlanted');
    assert.equal(autoSceneEvent(planted, defusing), null);
    assert.equal(autoSceneEvent(defusing, defused), 'bombDefused');
    assert.equal(autoSceneEvent(carried, defused), 'bombDefused');
  });

  it('prioritises map changes and round end over sub-states', () => {
    const live = makeState({ mapName: 'de_mirage' });
    const nextMap = makeState({ mapName: 'de_inferno' });
    assert.equal(autoSceneEvent(live, nextMap), 'mapChanged');

    const liveCarried = makeState({
      bomb: { state: 'carried', countdown: 0 },
    });
    const overPlanted = makeState({
      phase: 'over',
      bomb: { state: 'planted', countdown: 38, site: 'A' },
    });
    assert.equal(autoSceneEvent(liveCarried, overPlanted), 'roundOver');
  });
});

describe('auto-scene config', () => {
  it('returns the mapped scene only when enabled', () => {
    const config = autoSceneConfigSchema.parse({
      scenes: { roundOver: 'HUD Round Over' },
    });
    assert.equal(resolveAutoScene(config, 'roundOver'), 'HUD Round Over');
    assert.equal(resolveAutoScene(config, 'live'), null);

    const disabled = autoSceneConfigSchema.parse({
      enabled: false,
      scenes: { roundOver: 'HUD Round Over' },
    });
    assert.equal(resolveAutoScene(disabled, 'roundOver'), null);
  });

  it('rejects unknown events and empty scene names', () => {
    assert.equal(
      autoSceneConfigSchema.safeParse({ scenes: { nope: 'X' } }).success,
      false,
    );
    assert.equal(
      autoSceneConfigSchema.safeParse({ scenes: { live: '' } }).success,
      false,
    );
    assert.equal(
      autoSceneConfigSchema.safeParse({ minIntervalMs: -1 }).success,
      false,
    );
    assert.equal(autoSceneConfigSchema.safeParse({ scenes: { live: 'Live' } }).success, true);
  });
});

describe('resolveSceneTarget', () => {
  it('passes literal OBS scene names through', () => {
    assert.deepEqual(resolveSceneTarget('06 Timeout', 1), {
      scene: '06 Timeout',
      preset: null,
    });
  });

  it('resolves {map} and preset:map from the map number with clamping', () => {
    assert.deepEqual(resolveSceneTarget('{map}', 1), {
      scene: '03 Map 1',
      preset: null,
    });
    assert.deepEqual(resolveSceneTarget('preset:map', 2), {
      scene: '04 Map 2',
      preset: 'map',
    });
    assert.equal(resolveSceneTarget('preset:map', 3)?.scene, '05 Map 3');
    assert.equal(resolveSceneTarget('preset:map', 9)?.scene, '05 Map 3');
    assert.equal(resolveSceneTarget('preset:map', 0)?.scene, '03 Map 1');
    assert.equal(resolveSceneTarget('preset:timeout', 1)?.scene, '06 Timeout');
    assert.equal(resolveSceneTarget('preset:timeout', 1)?.preset, 'timeout');
    assert.equal(
      resolveSceneTarget('preset:post-match', 3)?.scene,
      '08 Post-match',
    );
    assert.equal(resolveSceneTarget('preset:map-break', 2)?.scene, '07 Map Break');
  });

  it('returns null for unknown presets or empty values', () => {
    assert.equal(resolveSceneTarget('preset:nope', 1), null);
    assert.equal(resolveSceneTarget('preset:', 1), null);
    assert.equal(resolveSceneTarget('   ', 1), null);
    assert.equal(resolveSceneTarget('', 1), null);
  });

  it('accepts custom map scene names', () => {
    assert.equal(
      resolveSceneTarget('preset:map', 2, ['Map A', 'Map B'])?.scene,
      'Map B',
    );
    assert.equal(
      resolveSceneTarget('preset:map', 5, ['Map A', 'Map B'])?.scene,
      'Map B',
    );
  });
});
