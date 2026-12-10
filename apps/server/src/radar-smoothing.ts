import type { HudState } from '@cs2-hud/shared';
import { calibrationFor, radarPoint, type Vec3 } from './maps';

/*
 * GSI positions jitter even when a player moves in a straight line, because the
 * game interpolates. drweissbrot/cs-hud solves this by averaging the last
 * handful of positions before projecting them onto the radar, so we do the
 * same. A teleport (>128 units in one packet) clears the history.
 */
const WINDOW = 8;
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

        const average = samples.reduce(
          (sum, sample) => ({
            x: sum.x + sample.x / samples.length,
            y: sum.y + sample.y / samples.length,
            z: sum.z + sample.z / samples.length,
          }),
          { x: 0, y: 0, z: 0 },
        );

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
