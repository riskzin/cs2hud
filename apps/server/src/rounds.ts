import {
  OVERTIME_MAX_ROUNDS,
  type GsiPayload,
  type HudState,
  type RoundMethod,
  type RoundResult,
  type Side,
} from '@chudhud/shared';

const MAX_HISTORY = 12;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function sideFromReason(reason: string | undefined): Side | undefined {
  if (!reason) return undefined;
  const lower = reason.toLowerCase();
  if (lower.startsWith('ct_')) return 'CT';
  if (lower.startsWith('t_')) return 'T';
  return undefined;
}

function methodFromReason(reason: string | undefined): RoundMethod | undefined {
  if (!reason) return undefined;
  const lower = reason.toLowerCase();
  if (lower.endsWith('_defuse')) return 'defuse';
  if (lower.endsWith('_bomb')) return 'bomb';
  if (lower.endsWith('_elimination')) return 'elimination';
  if (lower.endsWith('_time')) return 'time';
  return undefined;
}

/**
 * Look up the outcome for a displayed round in `map.round_wins`.
 *
 * Keys are usually one-based global round numbers, but some CS2 builds reset
 * the map on every overtime (keys restart at 1), so overtime rounds also try
 * the key relative to the current overtime block.
 */
function reasonForRound(
  roundWins: Record<string, unknown> | undefined,
  round: number,
  maxRounds: number,
): string | undefined {
  if (!roundWins) return undefined;

  const direct = roundWins[String(round)];
  if (typeof direct === 'string' && direct) return direct;

  if (round > maxRounds) {
    // Only use the relative key when the map looks like a reset-key overtime
    // map (all keys are overtime-relative). A global-keyed map containing
    // regulation history must not reuse round 1's outcome for round 25.
    const numericKeys = Object.keys(roundWins)
      .map((key) => Number(key))
      .filter((key) => Number.isInteger(key) && key > 0);
    const looksReset =
      numericKeys.length > 0 &&
      numericKeys.every((key) => key <= OVERTIME_MAX_ROUNDS);
    if (!looksReset) return undefined;
    const intoOvertime = round - maxRounds;
    const key = ((intoOvertime - 1) % OVERTIME_MAX_ROUNDS) + 1;
    const relative = roundWins[String(key)];
    if (typeof relative === 'string' && relative) return relative;
  }
  return undefined;
}

/**
 * Round winners are not in GSI `round.win_team` for every packet, so the
 * authoritative signal is the score change between the previous and current
 * snapshot. When `map.round_wins` / `round.bomb` are present they supply the
 * exact ending condition (defuse, bomb, elimination, time); otherwise the
 * method falls back to the bomb state (current, then previous — score and
 * bomb state usually flip on the same packet) or unknown.
 */
export function updateRoundHistory(
  history: RoundResult[],
  previous: HudState | null,
  current: HudState,
  raw?: GsiPayload | null,
): RoundResult[] {
  if (!previous) return history;
  if (previous.match.mapName !== current.match.mapName) return [];
  if (current.round < previous.round) return [];
  // A jump of more than one round is a discontinuity (missed packets, demo
  // seek, restored stale snapshot); do not record a bogus intervening round.
  if (current.round > previous.round + 1) return [];

  const aScored = current.teams.a.score > previous.teams.a.score;
  const bScored = current.teams.b.score > previous.teams.b.score;
  if (!aScored && !bScored) return history;
  if (aScored && bScored) return history;

  const round = previous.round;
  if (history.some((entry) => entry.round === round)) return history;

  const rawRound = asRecord(raw?.round);
  const rawMap = asRecord(raw?.map);
  const roundWins = asRecord(rawMap?.round_wins);
  const reason = reasonForRound(roundWins, round, current.maxRounds);

  const winner: 'a' | 'b' = aScored ? 'a' : 'b';

  // The side naming in the reason must agree with the side of the team that
  // scored; if the packet arrived after a halftime swap, ignore the reason.
  const winnerSide = current.teams[winner].side;
  const reasonSide = sideFromReason(reason);
  const reasonMatchesWinner = !reasonSide || reasonSide === winnerSide;

  let method: RoundMethod =
    (reasonMatchesWinner ? methodFromReason(reason) : undefined) ?? 'unknown';

  if (method === 'unknown') {
    const roundBomb =
      typeof rawRound?.bomb === 'string'
        ? rawRound.bomb.toLowerCase()
        : '';
    if (roundBomb === 'exploded') method = 'bomb';
    else if (roundBomb === 'defused') method = 'defuse';
    // Score and bomb state flip on the same packet, so the previous snapshot's
    // bomb is already stale; current.bomb.state still names the ending.
    else if (current.bomb.state === 'exploded') method = 'bomb';
    else if (current.bomb.state === 'defused') method = 'defuse';
    else if (previous.bomb.state === 'exploded') method = 'bomb';
    else if (previous.bomb.state === 'defused') method = 'defuse';
  }

  const entry: RoundResult = {
    round,
    winner,
    method,
    scoreA: current.teams.a.score,
    scoreB: current.teams.b.score,
    ...(reason && reasonMatchesWinner ? { reason } : {}),
  };

  return [...history, entry].slice(-MAX_HISTORY);
}
