import type { CSSProperties } from 'react';
import type { HudState, TeamState } from '@chudhud/shared';
import { BombIcon, DefuseIcon, SkullIcon } from '@/components/icons';
import { readableInk, teamSurface } from '@/lib/color';

/**
 * Round history for timeouts/downtime. Winners are inferred server-side from
 * score changes; the method is only known when the bomb ended the round.
 */
export function RoundHistory({
  state,
  left,
  right,
}: {
  state: HudState;
  left: TeamState;
  right: TeamState;
}) {
  const history = state.roundHistory ?? [];
  if (state.phase !== 'paused' || history.length === 0) {
    return null;
  }

  return (
    <section className="round-history panel" aria-label="Round history">
      <div className="rh-head">
        <span>ROUND HISTORY</span>
        <span>LAST {history.length}</span>
      </div>

      <div className="rh-list">
        {history.map((result) => {
          const team = result.winner === 'a' ? left : right;
          const method =
            result.method === 'bomb'
              ? 'bomb'
              : result.method === 'defuse'
                ? 'defuse'
                : 'elimination';

          return (
            <span
              key={result.round}
              className="rh-chip"
              style={
                {
                  '--team-color': team.color,
                  '--team-surface': teamSurface(team.color),
                  '--team-ink': readableInk(teamSurface(team.color)),
                } as CSSProperties
              }
              title={`Round ${result.round}: ${team.name} (${method}) — ${result.scoreA}:${result.scoreB}`}
            >
              <b>{result.round}</b>
              <span className="rh-method">
                {result.method === 'bomb' ? (
                  <BombIcon size={11} />
                ) : result.method === 'defuse' ? (
                  <DefuseIcon size={11} />
                ) : (
                  <SkullIcon size={11} />
                )}
              </span>
            </span>
          );
        })}
      </div>
    </section>
  );
}
