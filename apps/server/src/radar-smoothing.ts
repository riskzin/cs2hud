import type { HudState } from '@chudhud/shared';
import { calibrationFor, radarPoint, type Vec3 } from './maps';

/*
 * GSI positions jitter even when a player moves in a straight line, because the
 * game interpolates. drweissbrot/cs-hud solves this by averaging the last
 * handful of positions before projecting them onto the radar, so we do the
 * same. A teleport (>128 units in one packet) clears the history.
 *
 * Five samples (~0.5s at GSI's 10 Hz) keeps jitter down without the half-second
 * trail an eight-sample window added on top of the overlay interpolation.
 */
const WINDOW = 5;
const TELEPORT_DISTANCE = 128;

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export class RadarSmoother {
  private history = new Map<string, Vec3[]>();
  private mapName = '';

  reset(): void {
    this.history.clear();
    this.mapName = '';
  }

  smooth(state: HudState): void {
    if (state.match.mapName !== this.mapName) {
      this.reset();
      this.mapName = state.match.mapName;
    }

    const calibration = calibrationFor(state.match.mapName);
    if (!calibration) return;

    for (const team of [state.teams.a, state.teams.b]) {
      for (const player of team.players) {
        const position = player.worldPosition;
        if (!position) continue;

        let samples = this.history.get(player.steamId) ?? [];
        const last = samples[samples.length - 1];
        if (last && distance(last, position) > TELEPORT_DISTANCE) {
          samples = [];
        }

        samples.push(position);
        if (samples.length > WINDOW) samples.shift();
        this.history.set(player.steamId, samples);

        let sumX = 0;
        let sumY = 0;
        let sumZ = 0;
        for (const sample of samples) {
          sumX += sample.x;
          sumY += sample.y;
          sumZ += sample.z;
        }
        const count = samples.length;
        const average: Vec3 = {
          x: sumX / count,
          y: sumY / count,
          z: sumZ / count,
        };

        player.radar = {
          ...radarPoint(calibration, average),
          ...(player.radar?.angle !== undefined
            ? { angle: player.radar.angle }
            : {}),
        };
      }
    }
  }
}
