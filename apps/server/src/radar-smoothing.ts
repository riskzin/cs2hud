import type { HudState } from '@chudhud/shared';
import { calibrationFor, radarPoint } from './maps';

/*
 * Server-side radar positions are deliberately not lag-averaged.
 *
 * This used to keep a 5-sample moving average of world positions before
 * projecting them onto the radar (plus an 8-sample window before that). Live
 * CS2 GSI delivers packets every ~210 ms, so five samples averaged positions
 * from ~840 ms earlier and their mean sat two packets (~420 ms) behind the
 * player: a long trail on every stop and corner, and a quarter of a second of
 * pure latency on top of the overlay interpolation. Raw GSI positions do not
 * jitter frame to frame; the visible "jitter" was the packet cadence itself.
 *
 * Smoothing now lives where it can run at display refresh rate: the overlay's
 * motion tracker (apps/overlay/src/lib/radar-motion.ts) predicts between
 * samples, filters velocity and corrects errors through a critically damped
 * spring. The server's job is to report the newest observed position without
 * adding delay. The class stays as the single place that projects world
 * positions onto the radar for the live snapshot, and keeps `angle` intact.
 */
export class RadarSmoother {
  private mapName = '';

  reset(): void {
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

        player.radar = {
          ...radarPoint(calibration, position),
          ...(player.radar?.angle !== undefined
            ? { angle: player.radar.angle }
            : {}),
        };
      }
    }
  }
}
