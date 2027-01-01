import type {
  HudState,
  RoundMethod,
  RoundResult,
  TeamState,
} from '@chudhud/shared';

export type RoundHistoryMethod = RoundMethod;

/** Never turn an unknown ending condition into a claimed elimination. */
export function roundHistoryMethod(method: string): RoundHistoryMethod {
  switch (method) {
    case 'bomb':
    case 'defuse':
    case 'elimination':
    case 'time':
      return method;
    default:
      return 'unknown';
  }
}

/** Resolve by sticky team id, not by current left/right screen orientation. */
export function roundHistoryWinner(
  result: Pick<RoundResult, 'winner'>,
  teams: HudState['teams'],
): TeamState | null {
  if (result.winner === 'a') return teams.a;
  if (result.winner === 'b') return teams.b;
  return null;
}
