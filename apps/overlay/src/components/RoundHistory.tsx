import type { CSSProperties } from 'react';
import type { HudState } from '@chudhud/shared';
import { BombIcon, DefuseIcon, SkullIcon, TimeIcon } from '@/components/icons';
import { readableInk, teamSurface } from '@/lib/color';
import {
  roundHistoryMethod,
  roundHistoryWinner,
} from '@/lib/round-history';

const UNKNOWN_COLOR = '#8fa3b5';

/**
 * Round history for timeouts/downtime. Winners and methods are inferred
 * server-side from score changes and GSI round_wins data.
 */
export function RoundHistory({ state }: { state: HudState }) {
  const history = state.roundHistory ?? [];
  if (state.phase !== 'paused' || history.length === 0) {
    return null;
  }

  return (
    <section className="round-history" aria-label="Round history">
      <div className="rh-head">
        <span>ROUND HISTORY</span>
        <span>LAST {history.length}</span>
      </div>

      <div className="rh-list">
        {history.map((result) => {
          const team = roundHistoryWinner(result, state.teams);
          const method = roundHistoryMethod(result.method);
          const color = team?.color ?? UNKNOWN_COLOR;
          const surface = teamSurface(color);

          return (
            <span
              key={result.round}
              className={`rh-chip ${team ? '' : 'is-unknown'}`}
              style={
                {
                  '--team-color': color,
                  '--team-surface': surface,
                  '--team-ink': readableInk(surface),
                } as CSSProperties
              }
              title={`Round ${result.round}: ${
                team ? team.name : 'Unknown winner'
              } (${method}) — ${result.scoreA}:${result.scoreB}`}
            >
              <b>{result.round}</b>
              <span className="rh-method">
                {method === 'bomb' ? (
                  <BombIcon size={11} />
                ) : method === 'defuse' ? (
                  <DefuseIcon size={11} />
                ) : method === 'time' ? (
                  <TimeIcon size={11} />
                ) : method === 'elimination' ? (
                  <SkullIcon size={11} />
                ) : (
                  <span className="rh-method-unknown" aria-label="unknown">
                    ?
                  </span>
                )}
              </span>
            </span>
          );
        })}
      </div>
    </section>
  );
}
