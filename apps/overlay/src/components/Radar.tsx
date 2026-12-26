import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import type { HudState, TeamState } from '@chudhud/shared';
import { readableInk } from '@/lib/color';

interface RadarProps {
  state: HudState;
  left: TeamState;
  right: TeamState;
}

/*
 * SimpleRadar art for the four maps it ships; CS2 overview art for the rest.
 * Nuke/Train/Vertigo have separate lower floors, chosen by the focused
 * player's height.
 */
const RADAR_IMAGES: Record<string, string> = {
  de_ancient: '/radars/de_ancient.png',
  de_anubis: '/radars/de_anubis.png',
  de_cache: '/radars/de_cache.webp',
  de_dust2: '/radars/de_dust2.webp',
  de_inferno: '/radars/de_inferno.png',
  de_mirage: '/radars/de_mirage.webp',
  de_nuke: '/radars/de_nuke.webp',
  de_overpass: '/radars/de_overpass.png',
  de_train: '/radars/de_train.png',
  de_vertigo: '/radars/de_vertigo.png',
};

const LOWER_FLOORS: Record<string, { below: number; image: string }> = {
  de_nuke: { below: -495, image: '/radars/de_nuke_lower.webp' },
  de_train: { below: -50, image: '/radars/de_train_lower.png' },
  de_vertigo: { below: 11700, image: '/radars/de_vertigo_lower.png' },
};

/** In-flight utility icons; settled smoke uses the cloud marker instead. */
const GRENADE_ICONS: Record<
  string,
  { slug: string; label: string } | undefined
> = {
  smoke: { slug: 'smokegrenade', label: 'Smoke in flight' },
  flash: { slug: 'flashbang', label: 'Flashbang' },
  he: { slug: 'hegrenade', label: 'HE grenade' },
  decoy: { slug: 'decoy', label: 'Decoy' },
  firebomb: { slug: 'molotov', label: 'Molotov / incendiary' },
};

export const Radar = memo(function Radar({ state, left, right }: RadarProps) {
  const entries = useMemo(
    () => [
      ...state.teams.a.players.map((player) => ({
        player,
        team: state.teams.a,
        slot: player.observerSlot + 1,
      })),
      ...state.teams.b.players.map((player) => ({
        player,
        team: state.teams.b,
        slot: player.observerSlot + 1,
      })),
    ],
    [state.teams.a, state.teams.b],
  );

  const markerRefs = useRef(new Map<string, HTMLDivElement>());
  const currentPositions = useRef(new Map<string, { x: number; y: number }>());
  const targetPositions = useRef(new Map<string, { x: number; y: number }>());
  const markerAnimations = useRef(
    new Map<
      string,
      { fromX: number; fromY: number; toX: number; toY: number; start: number }
    >(),
  );
  const headingRefs = useRef(new Map<string, HTMLSpanElement>());
  const currentAngles = useRef(new Map<string, number>());
  const targetAngles = useRef(new Map<string, number>());
  const [deadMarkers, setDeadMarkers] = useState<
    Array<{ id: string; team: TeamState; x: number; y: number }>
  >([]);
  const roundRef = useRef(state.round);
  const lastAlivePositions = useRef(
    new Map<string, { x: number; y: number }>(),
  );

  // Keep an X at the death spot for the rest of the round, even if GSI stops
  // listing that player.
  useEffect(() => {
    const roundChanged = state.round !== roundRef.current;
    roundRef.current = state.round;
    const lastAlive = lastAlivePositions.current;
    if (roundChanged) lastAlive.clear();

    setDeadMarkers((previous) => {
      const next = new Map(
        roundChanged ? [] : previous.map((marker) => [marker.id, marker]),
      );

      for (const { player, team } of entries) {
        if (player.alive) {
          if (player.radar) {
            lastAlive.set(player.steamId, {
              x: player.radar.x,
              y: player.radar.y,
            });
          }
          next.delete(player.steamId);
          continue;
        }
        if (!player.radar) continue;
        // Freeze at the last position seen while alive; GSI's position for
        // dead players can drift or follow the observed player.
        if (next.has(player.steamId)) continue;
        const spot = lastAlive.get(player.steamId);
        next.set(player.steamId, {
          id: player.steamId,
          team,
          x: spot?.x ?? player.radar.x,
          y: spot?.y ?? player.radar.y,
        });
      }

      const values = [...next.values()];
      if (
        values.length === previous.length &&
        values.every(
          (marker) =>
            previous.some(
              (old) =>
                old.id === marker.id && old.x === marker.x && old.y === marker.y,
            ),
        )
      ) {
        return previous;
      }
      return values;
    });
  }, [entries, state.round]);

  // Feed the latest snapshot positions into the interpolation targets.
  useEffect(() => {
    const targets = targetPositions.current;
    const angles = targetAngles.current;
    const active = new Set<string>();
    const now = performance.now();

    for (const { player } of entries) {
      // Dead markers are frozen separately; only live markers interpolate.
      if (!player.radar || !player.alive) continue;

      const { x, y } = player.radar;
      const previous = targets.get(player.steamId);
      active.add(player.steamId);

      if (!previous || previous.x !== x || previous.y !== y) {
        const current = currentPositions.current.get(player.steamId) ?? {
          x,
          y,
        };
        const jump = Math.abs(x - current.x) + Math.abs(y - current.y);
        markerAnimations.current.set(player.steamId, {
          fromX: jump > 0.12 ? x : current.x,
          fromY: jump > 0.12 ? y : current.y,
          toX: x,
          toY: y,
          start: now,
        });
        targets.set(player.steamId, { x, y });
      }

      if (player.radar.angle !== undefined) {
        angles.set(player.steamId, player.radar.angle);
      }
    }

    if (state.bomb.state === 'planted' && state.bomb.radar) {
      targets.set('__bomb', {
        x: state.bomb.radar.x,
        y: state.bomb.radar.y,
      });
      active.add('__bomb');
    }

    for (const key of [...targets.keys()]) {
      if (active.has(key)) continue;
      targets.delete(key);
      markerRefs.current.delete(key);
      currentPositions.current.delete(key);
      markerAnimations.current.delete(key);
    }

    for (const key of [...angles.keys()]) {
      if (active.has(key)) continue;
      angles.delete(key);
      headingRefs.current.delete(key);
      currentAngles.current.delete(key);
    }
  }, [entries, state.bomb.state, state.bomb.radar]);

  // Move markers at a constant speed between packets on every animation frame.
  useEffect(() => {
    const radarSize = 380;
    // With reduced motion, snap straight to the target instead of gliding.
    const durationMs = window.matchMedia('(prefers-reduced-motion: reduce)')
      .matches
      ? 0
      : 130;
    let frame = 0;

    const animate = () => {
      const now = performance.now();

      for (const [id, animation] of markerAnimations.current) {
        const t =
          durationMs === 0
            ? 1
            : Math.min(1, (now - animation.start) / durationMs);
        const x = animation.fromX + (animation.toX - animation.fromX) * t;
        const y = animation.fromY + (animation.toY - animation.fromY) * t;

        currentPositions.current.set(id, { x, y });
        const element = markerRefs.current.get(id);
        if (element) {
          element.style.transform = `translate3d(${x * radarSize}px, ${
            y * radarSize
          }px, 0)`;
        }
        if (t >= 1) markerAnimations.current.delete(id);
      }

      for (const [id, target] of targetAngles.current) {
        const current = currentAngles.current.get(id) ?? target;
        const delta = ((target - current + 540) % 360) - 180;
        const next =
          durationMs === 0 || Math.abs(delta) < 0.05
            ? target
            : (current + delta * 0.25 + 360) % 360;
        currentAngles.current.set(id, next);
        const heading = headingRefs.current.get(id);
        if (heading) heading.style.transform = `rotate(${next}deg)`;
        // Stop easing once converged; the next snapshot re-arms the target.
        if (next === target) targetAngles.current.delete(id);
      }

      frame = requestAnimationFrame(animate);
    };

    frame = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frame);
  }, []);

  const hasRadar = entries.some(({ player }) => Boolean(player.radar));

  const focusEntry =
    entries.find(({ player }) => player.steamId === state.focusSteamId) ??
    entries[0];
  const focusZ = focusEntry?.player.worldPosition?.z;
  const lower = LOWER_FLOORS[state.match.mapName];
  const radarImage =
    lower && focusZ !== undefined && focusZ < lower.below
      ? lower.image
      : RADAR_IMAGES[state.match.mapName];

  const colorFor = (side: 'CT' | 'T' | undefined) =>
    side === left.side
      ? left.color
      : side === right.side
        ? right.color
        : '#8fa3b5';

  return (
    <aside className="radar">
      <div className="radar-head">
        <span className="radar-series">{state.match.format}</span>
        <span className="radar-map">
          {state.match.mapDisplayName.toUpperCase()}
          <em>MAP {state.match.mapNumber}</em>
        </span>
      </div>

      <div className="radar-body">
        {radarImage ? (
          <img className="radar-map-image" src={radarImage} alt="" draggable={false} />
        ) : (
          <svg className="radar-schematic" viewBox="0 0 100 100" aria-hidden="true">
            <defs>
              <pattern
                id="radar-grid"
                width="8"
                height="8"
                patternUnits="userSpaceOnUse"
              >
                <circle cx="0.5" cy="0.5" r="0.28" fill="rgba(255,255,255,0.08)" />
              </pattern>
            </defs>
            <rect width="100" height="100" fill="url(#radar-grid)" />
            <path
              className="radar-outline"
              d="M7 19 L20 8 L37 12 L49 6 L67 10 L91 17 L95 33 L87 47 L93 63 L85 82 L65 94 L47 88 L29 95 L11 83 L6 65 L12 50 Z"
            />
            <path
              className="radar-room"
              d="M18 25 H36 V41 H54 V61 H73 V78 M43 14 V31 H61 V47 M22 66 V79 H40 M64 18 H79 V37 M52 66 H65 V79"
            />
            <rect className="radar-site" x="17" y="56" width="20" height="16" rx="1.2" />
            <rect className="radar-site" x="64" y="18" width="19" height="15" rx="1.2" />
            <text className="radar-site-label" x="27" y="67">
              A
            </text>
            <text className="radar-site-label" x="73.5" y="28">
              B
            </text>
          </svg>
        )}

        <div className="radar-layer">
          {(state.grenades ?? []).map((grenade) => {
            const style = {
              '--x': grenade.x,
              '--y': grenade.y,
            } as CSSProperties;

            if (grenade.type === 'inferno') {
              return (grenade.flames ?? []).map((flame, index) => (
                <span
                  key={`${grenade.id}-flame-${index}`}
                  className="radar-flame"
                  style={
                    {
                      '--x': flame.x,
                      '--y': flame.y,
                    } as CSSProperties
                  }
                />
              ));
            }

            // A settled smoke is an area, not a projectile: draw a soft cloud.
            if (grenade.type === 'smoke' && !grenade.inFlight) {
              return (
                <span key={grenade.id} className="radar-smoke" style={style} />
              );
            }

            const nade = GRENADE_ICONS[grenade.type];
            if (!nade) return null;

            return (
              <span
                key={grenade.id}
                className="radar-nade"
                style={
                  {
                    ...style,
                    '--team': colorFor(grenade.side),
                  } as CSSProperties
                }
                title={nade.label}
              >
                <i
                  style={
                    {
                      '--icon': `url(/weapons/${nade.slug}.svg)`,
                    } as CSSProperties
                  }
                />
              </span>
            );
          })}

          {deadMarkers.map((marker) => (
            <div
              key={`dead-${marker.id}`}
              className="radar-marker is-dead"
              style={
                {
                  '--x': marker.x,
                  '--y': marker.y,
                  '--team': marker.team.color,
                } as CSSProperties
              }
            >
              <span className="marker-x">✕</span>
            </div>
          ))}

          {entries.map(({ player, team, slot }) => {
            if (!player.radar || !player.alive) return null;

            const focused = player.steamId === state.focusSteamId;
            const style = {
              '--x': player.radar.x,
              '--y': player.radar.y,
              '--team': team.color,
            } as CSSProperties;

            return (
              <div
                key={player.steamId}
                className={`radar-marker ${focused ? 'is-focused' : ''}`}
                style={style}
                title={player.name}
                ref={(element) => {
                  if (element) markerRefs.current.set(player.steamId, element);
                  else markerRefs.current.delete(player.steamId);
                }}
              >
                {focused && <span className="marker-ring" />}
                {player.radar.angle !== undefined && (
                  <span
                    className="marker-heading"
                    ref={(element) => {
                      if (element) {
                        headingRefs.current.set(player.steamId, element);
                      } else {
                        headingRefs.current.delete(player.steamId);
                      }
                    }}
                  >
                    <i />
                  </span>
                )}
                <span
                  className="marker-dot"
                  style={
                    {
                      '--marker-ink': readableInk(team.color),
                    } as CSSProperties
                  }
                >
                  <b>{slot}</b>
                </span>
              </div>
            );
          })}

          {state.bomb.state === 'planted' && state.bomb.radar && (
            <div
              className="radar-marker radar-marker--bomb"
              style={
                {
                  '--x': state.bomb.radar.x,
                  '--y': state.bomb.radar.y,
                } as CSSProperties
              }
              ref={(element) => {
                if (element) markerRefs.current.set('__bomb', element);
                else markerRefs.current.delete('__bomb');
              }}
            >
              <span className="marker-bomb-pulse" />
              <span className="marker-bomb" />
            </div>
          )}

          {!hasRadar && !radarImage && (
            <span className="radar-pending">RADAR CALIBRATION PENDING</span>
          )}
        </div>
      </div>

      <div className="radar-foot">
        <span>
          <i className="side-dot" style={{ background: left.color }} />
          {left.shortName} {left.side}
        </span>
        <span>
          <i className="side-dot" style={{ background: right.color }} />
          {right.shortName} {right.side}
        </span>
        <span className="radar-site-legend">A / B</span>
      </div>
    </aside>
  );
});
