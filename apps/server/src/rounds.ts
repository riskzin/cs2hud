import type { HudState, RoundResult } from '@chudhud/shared';

const MAX_HISTORY = 12;

/**
 * Round winners are not in GSI, so infer them from score changes and record
 * the ending condition when the packet reveals one (bomb exploded/defused).
 */
export function updateRoundHistory(
  history: RoundResult[],
  previous: HudState | null,
  current: HudState,
): RoundResult[] {
  if (!previous) return history;
  if (previous.match.mapName !== current.match.mapName) return [];
  if (current.round < previous.round) return [];

  const aScored = current.teams.a.score > previous.teams.a.score;
  const bScored = current.teams.b.score > previous.teams.b.score;
  if (!aScored && !bScored) return history;

  const round = previous.round;
  if (history.some((entry) => entry.round === round)) return history;

  const method =
    previous.bomb.state === 'exploded'
      ? 'bomb'
      : previous.bomb.state === 'defused'
        ? 'defuse'
        : 'unknown';

  const entry: RoundResult = {
    round,
    winner: aScored ? 'a' : 'b',
    method,
    scoreA: current.teams.a.score,
    scoreB: current.teams.b.score,
  };

  return [...history, entry].slice(-MAX_HISTORY);
}
