import type { HudState, TeamState } from '@cs2-hud/shared';

/**
 * Resolve the left/right teams for the current overlay orientation.
 * Left/right is a control-plane choice; it must not follow CT/T sides.
 */
export function matchSides(state: HudState): {
  left: TeamState;
  right: TeamState;
} {
  const left = state.teams[state.match.leftTeamId];
  const right = state.teams[state.match.leftTeamId === 'a' ? 'b' : 'a'];
  return { left, right };
}
