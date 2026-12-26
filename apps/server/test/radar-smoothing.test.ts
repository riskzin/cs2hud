import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMockState, type HudState, type WorldPosition } from '@chudhud/shared';
import { calibrationFor, radarPoint } from '../src/maps';
import { RadarSmoother } from '../src/radar-smoothing';

function snapshot(
  mapName: string,
  positions: Array<{ id: string; position: WorldPosition }>,
): HudState {
  const state = createMockState();
  state.match.mapName = mapName;
  const template = state.teams.a.players[0];
  state.teams.a.players = positions.map(({ id, position }) => ({
    ...template,
    steamId: id,
    worldPosition: position,
    radar: undefined,
  }));
  state.teams.b.players = [];
  return state;
}

const calibration = calibrationFor('de_mirage');

describe('RadarSmoother', () => {
  it('projects a single sample through the calibration', () => {
    const smoother = new RadarSmoother();
    const state = snapshot('de_mirage', [
      { id: 'p1', position: { x: 0, y: 0, z: 0 } },
    ]);
    smoother.smooth(state);

    assert.ok(calibration);
    assert.deepEqual(
      state.teams.a.players[0].radar,
      radarPoint(calibration, { x: 0, y: 0, z: 0 }),
    );
  });

  it('reports the newest sample without a trailing average', () => {
    const smoother = new RadarSmoother();
    assert.ok(calibration);

    // A player running in a straight line at 10 Hz: every snapshot must land
    // on that snapshot's position (a moving average would trail by 2 packets).
    for (let i = 0; i <= 12; i += 1) {
      const position = { x: i * 40, y: 100, z: 0 };
      const state = snapshot('de_mirage', [{ id: 'p1', position }]);
      smoother.smooth(state);
      assert.deepEqual(
        state.teams.a.players[0].radar,
        radarPoint(calibration, position),
      );
    }
  });

  it('snaps to a teleport and stays exact afterwards', () => {
    const smoother = new RadarSmoother();
    assert.ok(calibration);
    for (let i = 0; i < 4; i += 1) {
      smoother.smooth(
        snapshot('de_mirage', [{ id: 'p1', position: { x: i * 30, y: 0, z: 0 } }]),
      );
    }

    const teleported = { x: 1000, y: 0, z: 0 };
    const state = snapshot('de_mirage', [{ id: 'p1', position: teleported }]);
    smoother.smooth(state);
    assert.deepEqual(
      state.teams.a.players[0].radar,
      radarPoint(calibration, teleported),
    );

    const next = { x: 1040, y: 0, z: 0 };
    const after = snapshot('de_mirage', [{ id: 'p1', position: next }]);
    smoother.smooth(after);
    assert.deepEqual(
      after.teams.a.players[0].radar,
      radarPoint(calibration, next),
    );
  });

  it('keeps the heading produced by normalization', () => {
    const smoother = new RadarSmoother();
    assert.ok(calibration);
    const state = snapshot('de_mirage', [
      { id: 'p1', position: { x: 120, y: 240, z: 0 } },
    ]);
    state.teams.a.players[0].radar = { x: 0, y: 0, angle: 137.5 };
    smoother.smooth(state);

    assert.deepEqual(state.teams.a.players[0].radar, {
      ...radarPoint(calibration, { x: 120, y: 240, z: 0 }),
      angle: 137.5,
    });
  });

  it('recalibrates when the map changes', () => {
    const smoother = new RadarSmoother();
    smoother.smooth(
      snapshot('de_mirage', [{ id: 'p1', position: { x: 0, y: 0, z: 0 } }]),
    );
    smoother.smooth(
      snapshot('de_mirage', [{ id: 'p1', position: { x: 100, y: 0, z: 0 } }]),
    );

    const inferno = snapshot('de_inferno', [
      { id: 'p1', position: { x: 0, y: 0, z: 0 } },
    ]);
    smoother.smooth(inferno);
    const infernoCalibration = calibrationFor('de_inferno');
    assert.ok(infernoCalibration);
    assert.deepEqual(
      inferno.teams.a.players[0].radar,
      radarPoint(infernoCalibration, { x: 0, y: 0, z: 0 }),
    );
  });

  it('leaves players without a world position alone', () => {
    const smoother = new RadarSmoother();
    const state = snapshot('de_mirage', []);
    const template = createMockState().teams.a.players[0];
    state.teams.a.players = [
      { ...template, steamId: 'p1', worldPosition: undefined, radar: undefined },
    ];
    smoother.smooth(state);
    assert.equal(state.teams.a.players[0].radar, undefined);
  });
});
