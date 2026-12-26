import { z } from 'zod';
import type { HudState } from '@chudhud/shared';

/**
 * Optional automatic OBS scene switching driven by GSI transitions.
 *
 * The operator maps game events ("roundOver", "bombPlanted", "live", ...)
 * to OBS scene names in `apps/server/data/auto-scene.json`:
 *
 *   {
 *     "enabled": true,
 *     "scenes": {
 *       "freezetime": "HUD Freeze Time",
 *       "live": "HUD Live",
 *       "bombPlanted": "HUD Bomb",
 *       "roundOver": "HUD Round Over"
 *     }
 *   }
 *
 * Disabled/empty by default so manual OBS control is never overridden unless
 * the operator opts in.
 */

export const AUTO_SCENE_EVENTS = [
  'mapChanged',
  'matchOver',
  'roundOver',
  'bombPlanted',
  'bombDefused',
  'timeout',
  'warmup',
  'freezetime',
  'live',
] as const;

export type AutoSceneEvent = (typeof AUTO_SCENE_EVENTS)[number];

const sceneName = z.string().min(1).max(200);

export const autoSceneConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    /** Minimum millisecond gap between automatic scene switches. */
    minIntervalMs: z.number().int().min(0).max(60000).optional(),
    scenes: z
      .object({
        mapChanged: sceneName.optional(),
        matchOver: sceneName.optional(),
        roundOver: sceneName.optional(),
        bombPlanted: sceneName.optional(),
        bombDefused: sceneName.optional(),
        timeout: sceneName.optional(),
        warmup: sceneName.optional(),
        freezetime: sceneName.optional(),
        live: sceneName.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type AutoSceneConfig = z.infer<typeof autoSceneConfigSchema>;

function isMatchOver(state: HudState): boolean {
  return state.phase === 'gameover' || state.mapPhase === 'gameover';
}

/**
 * Classify the transition between two consecutive snapshots. Only real game
 * transitions count; re-renders from control-plane overrides look identical
 * and return null. Priority matters when a single packet ends several states
 * (e.g. round over after the bomb exploded).
 */
export function autoSceneEvent(
  previous: HudState | null,
  current: HudState,
): AutoSceneEvent | null {
  if (!previous) return null;

  if (previous.match.mapName !== current.match.mapName) return 'mapChanged';
  if (isMatchOver(current) && !isMatchOver(previous)) return 'matchOver';
  if (current.phase === 'over' && previous.phase !== 'over') return 'roundOver';
  if (
    current.bomb.state === 'planted' &&
    previous.bomb.state !== 'planted'
  ) {
    return 'bombPlanted';
  }
  if (current.bomb.state === 'defused' && previous.bomb.state !== 'defused') {
    return 'bombDefused';
  }
  if (current.phase === 'paused' && previous.phase !== 'paused') return 'timeout';
  if (current.phase === 'warmup' && previous.phase !== 'warmup') return 'warmup';
  if (
    current.phase === 'freezetime' &&
    previous.phase !== 'freezetime'
  ) {
    return 'freezetime';
  }
  if (current.phase === 'live' && previous.phase !== 'live') return 'live';
  return null;
}

/** Scene mapped to an event, or null when auto-switching is off/unmapped. */
export function resolveAutoScene(
  config: AutoSceneConfig,
  event: AutoSceneEvent,
): string | null {
  if (config.enabled === false) return null;
  return config.scenes?.[event] ?? null;
}
