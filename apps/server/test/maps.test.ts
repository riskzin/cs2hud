import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  calibrationFor,
  inferBombSite,
  radarAngle,
  radarPoint,
} from '../src/maps';

describe('map calibration', () => {
  it('leaves unknown maps uncalibrated', () => {
    assert.equal(calibrationFor('de_unknown'), undefined);
    assert.equal(calibrationFor('workshop_custom'), undefined);
  });

  it('maps the world origin on Mirage to the expected radar point', () => {
    const calibration = calibrationFor('de_mirage');
    assert.ok(calibration);
    const point = radarPoint(calibration, { x: 0, y: 0, z: 0 });
    // x = (0 - -3230) / 5 / 1024, y = (1713 - 0) / 5 / 1024
    assert.equal(point.x, 3230 / 5 / 1024);
    assert.equal(point.y, 1713 / 5 / 1024);
  });

  it('clamps positions outside the overview to 0..1', () => {
    const calibration = calibrationFor('de_dust2');
    assert.ok(calibration);
    const far = radarPoint(calibration, { x: 999999, y: -999999, z: 0 });
    assert.equal(far.x, 1);
    assert.equal(far.y, 1);
    const near = radarPoint(calibration, { x: -999999, y: 999999, z: 0 });
    assert.equal(near.x, 0);
    assert.equal(near.y, 0);
  });

  it('contains a calibration entry for every active-duty map', () => {
    const pool = [
      'de_ancient',
      'de_anubis',
      'de_cache',
      'de_dust2',
      'de_inferno',
      'de_mirage',
      'de_nuke',
      'de_overpass',
      'de_train',
      'de_vertigo',
    ];
    for (const map of pool) {
      const calibration = calibrationFor(map);
      assert.ok(calibration, map);
      assert.ok(calibration.scale > 0, `${map} scale`);
    }
  });
});

describe('radar heading', () => {
  const cases: Array<[number, number]> = [
    [0, 90],
    [90, 0],
    [180, 270],
    [270, 180],
    [-90, 180],
    [450, 0],
  ];

  for (const [yaw, expected] of cases) {
    it(`turns yaw ${yaw} into ${expected}`, () => {
      assert.equal(radarAngle(yaw), expected);
    });
  }
});

describe('bomb site inference', () => {
  it('picks the nearest site on Mirage', () => {
    const calibration = calibrationFor('de_mirage');
    assert.ok(calibration);
    assert.equal(inferBombSite(calibration, calibration.sites.a), 'A');
    assert.equal(inferBombSite(calibration, calibration.sites.b), 'B');
  });

  it('separates Nuke floors by height', () => {
    const calibration = calibrationFor('de_nuke');
    assert.ok(calibration);
    assert.equal(inferBombSite(calibration, calibration.sites.a), 'A');
    assert.equal(inferBombSite(calibration, calibration.sites.b), 'B');
  });

  it('does not confuse Vertigo sites despite the high altitude', () => {
    const calibration = calibrationFor('de_vertigo');
    assert.ok(calibration);
    assert.equal(inferBombSite(calibration, calibration.sites.a), 'A');
    assert.equal(inferBombSite(calibration, calibration.sites.b), 'B');
  });
});
