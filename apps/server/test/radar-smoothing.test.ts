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

  it('averages recent jittering samples', () => {
    const smoother = new RadarSmoother();
    smoother.smooth(snapshot('de_mirage', [{ id: 'p1', position: { x: 0, y: 0, z: 0 } }]));
    const state = snapshot('de_mirage', [
      { id: 'p1', position: { x: 100, y: 0, z: 0 } },
    ]);
    smoother.smooth(state);

    assert.ok(calibration);
    const expected = radarPoint(calibration, { x: 50, y: 0, z: 0 });
    assert.equal(state.teams.a.players[0].radar?.x, expected.x);
    assert.equal(state.teams.a.players[0].radar?.y, expected.y);
  });

  it('clears the history on a teleport', () => {
    const smoother = new RadarSmoother();
    smoother.smooth(snapshot('de_mirage', [{ id: 'p1', position: { x: 0, y: 0, z: 0 } }]));
    const state = snapshot('de_mirage', [
      { id: 'p1', position: { x: 1000, y: 0, z: 0 } },
    ]);
    smoother.smooth(state);

    assert.ok(calibration);
    assert.deepEqual(
      state.teams.a.players[0].radar,
      radarPoint(calibration, { x: 1000, y: 0, z: 0 }),
    );
  });

  it('keeps a bounded window', () => {
    const smoother = new RadarSmoother();
    for (let i = 0; i <= 20; i += 1) {
      smoother.smooth(
        snapshot('de_mirage', [{ id: 'p1', position: { x: i * 10, y: 0, z: 0 } }]),
      );
    }
    const state = snapshot('de_mirage', [
      { id: 'p1', position: { x: 210, y: 0, z: 0 } },
    ]);
    smoother.smooth(state);

    assert.ok(calibration);
    // WINDOW=5: the last 5 samples are 170..210, average 190
    assert.deepEqual(
      state.teams.a.players[0].radar,
      radarPoint(calibration, { x: 190, y: 0, z: 0 }),
    );
  });

  it('resets when the map changes', () => {
    const smoother = new RadarSmoother();
    smoother.smooth(snapshot('de_mirage', [{ id: 'p1', position: { x: 0, y: 0, z: 0 } }]));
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
});
