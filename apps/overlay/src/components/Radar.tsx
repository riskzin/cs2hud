import {
  Fragment,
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

/* Marker motion: the overlay renders at 60fps while GSI arrives ~10x/s.
 * Each snapshot starts a segment timed to the measured packet interval and
 * the last segment's velocity dead-reckons through late packets, so markers
 * never finish early and sit still between packets. */
const DEFAULT_RADAR_SIZE = 300;
const TELEPORT_DISTANCE = 0.12;
const MAX_EXTRAPOLATE_MS = 140;
const MIN_SEGMENT_MS = 70;
const MAX_SEGMENT_MS = 220;

interface MarkerMotion {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  start: number;
  duration: number;
  /** Normalized radar units per millisecond, used after `duration` elapses. */
  vx: number;
  vy: number;
}

interface FireArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

/* Slight size variation keeps a flame cluster from reading as a dot grid. */
const FLAME_SCALES = [0.9, 1.35, 0.75, 1.1, 0.85, 1.25] as const;

const FIRE_BOUNDS_PAD = 0.045;
const FIRE_BOUNDS_MIN = 0.075;
const FIRE_BOUNDS_MAX = 0.45;

/** Bounding ellipse for an inferno's flame points, with padding and sane caps. */
export function fireArea(flames: ReadonlyArray<{ x: number; y: number }>): FireArea | null {
  if (flames.length === 0) return null;

  let minX = flames[0].x;
  let maxX = minX;
  let minY = flames[0].y;
  let maxY = minY;
  for (let index = 1; index < flames.length; index += 1) {
    const flame = flames[index];
    if (flame.x < minX) minX = flame.x;
    if (flame.x > maxX) maxX = flame.x;
    if (flame.y < minY) minY = flame.y;
    if (flame.y > maxY) maxY = flame.y;
  }

  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    width: Math.min(
      FIRE_BOUNDS_MAX,
      Math.max(FIRE_BOUNDS_MIN, maxX - minX + FIRE_BOUNDS_PAD * 2),
    ),
    height: Math.min(
      FIRE_BOUNDS_MAX,
      Math.max(FIRE_BOUNDS_MIN, maxY - minY + FIRE_BOUNDS_PAD * 2),
    ),
  };
}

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

  const layerRef = useRef<HTMLDivElement | null>(null);
  const markerRefs = useRef(new Map<string, HTMLDivElement>());
  const currentPositions = useRef(new Map<string, { x: number; y: number }>());
  const markerAnimations = useRef(new Map<string, MarkerMotion>());
  const headingRefs = useRef(new Map<string, HTMLSpanElement>());
  const currentAngles = useRef(new Map<string, number>());
  const targetAngles = useRef(new Map<string, number>());
  const lastSnapshotAt = useRef(0);
  const lastUpdatedAt = useRef(0);
  const intervalRef = useRef(100);
  const reducedMotion = useRef(
    typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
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

  // Turn each snapshot into timed movement segments. Every live marker gets a
  // fresh segment so an unchanged target also settles any dead-reckoned drift.
  useEffect(() => {
    const now = performance.now();
    if (state.updatedAt !== lastUpdatedAt.current) {
      if (lastSnapshotAt.current > 0) {
        const delta = now - lastSnapshotAt.current;
        if (delta >= 25 && delta <= 1000) {
          intervalRef.current = intervalRef.current * 0.7 + delta * 0.3;
        }
      }
      lastSnapshotAt.current = now;
      lastUpdatedAt.current = state.updatedAt;
    }

    const duration = reducedMotion.current
      ? 0
      : Math.min(
          MAX_SEGMENT_MS,
          Math.max(MIN_SEGMENT_MS, intervalRef.current),
        );
    const active = new Set<string>();

    const startSegment = (id: string, x: number, y: number) => {
      active.add(id);
      const current = currentPositions.current.get(id) ?? { x, y };
      const jump = Math.abs(x - current.x) + Math.abs(y - current.y);
      const teleported = reducedMotion.current || jump > TELEPORT_DISTANCE;
      const fromX = teleported ? x : current.x;
      const fromY = teleported ? y : current.y;
      markerAnimations.current.set(id, {
        fromX,
        fromY,
        toX: x,
        toY: y,
        start: now,
        duration,
        vx: duration > 0 ? (x - fromX) / duration : 0,
        vy: duration > 0 ? (y - fromY) / duration : 0,
      });
    };

    for (const { player } of entries) {
      // Dead markers are frozen separately; only live markers interpolate.
      if (!player.radar || !player.alive) continue;
      const id = player.steamId;
      startSegment(id, player.radar.x, player.radar.y);
      if (player.radar.angle !== undefined) {
        targetAngles.current.set(id, player.radar.angle);
      }
    }

    if (state.bomb.state === 'planted' && state.bomb.radar) {
      startSegment('__bomb', state.bomb.radar.x, state.bomb.radar.y);
    }

    for (const id of [...markerAnimations.current.keys()]) {
      if (active.has(id)) continue;
      markerAnimations.current.delete(id);
      currentPositions.current.delete(id);
      markerRefs.current.delete(id);
    }

    for (const id of new Set([
      ...targetAngles.current.keys(),
      ...currentAngles.current.keys(),
    ])) {
      if (active.has(id)) continue;
      targetAngles.current.delete(id);
      currentAngles.current.delete(id);
      headingRefs.current.delete(id);
    }
  }, [entries, state.updatedAt, state.bomb.state, state.bomb.radar]);

  // Drive markers and headings on every animation frame.
  useEffect(() => {
    let frame = 0;
    let lastFrame = performance.now();

    const animate = (time: number) => {
      const dt = Math.min(64, Math.max(1, time - lastFrame));
      lastFrame = time;
      // Match the CSS radar size so transforms stay correct at any width.
      const radarSize = layerRef.current?.clientWidth || DEFAULT_RADAR_SIZE;

      for (const [id, motion] of markerAnimations.current) {
        const elapsed = time - motion.start;
        let x: number;
        let y: number;

        if (motion.duration <= 0) {
          x = motion.toX;
          y = motion.toY;
        } else if (elapsed <= motion.duration) {
          const t = Math.max(0, elapsed / motion.duration);
          x = motion.fromX + (motion.toX - motion.fromX) * t;
          y = motion.fromY + (motion.toY - motion.fromY) * t;
        } else {
          // Dead-reckon briefly through a late packet, then hold position.
          const extra = Math.min(elapsed - motion.duration, MAX_EXTRAPOLATE_MS);
          x = Math.min(1, Math.max(0, motion.toX + motion.vx * extra));
          y = Math.min(1, Math.max(0, motion.toY + motion.vy * extra));
        }

        const previous = currentPositions.current.get(id);
        if (previous && previous.x === x && previous.y === y) continue;
        currentPositions.current.set(id, { x, y });
        const element = markerRefs.current.get(id);
        if (element) {
          element.style.transform = `translate3d(${x * radarSize}px, ${
            y * radarSize
          }px, 0)`;
        }
      }

      // Frame-rate independent heading easing; stop once converged.
      const blend = reducedMotion.current
        ? 1
        : 1 - Math.exp(-dt / 55);
      for (const [id, target] of targetAngles.current) {
        const current = currentAngles.current.get(id) ?? target;
        const delta = ((target - current + 540) % 360) - 180;
        const next =
          blend === 1 || Math.abs(delta) < 0.05
            ? target
            : (current + delta * blend + 360) % 360;
        currentAngles.current.set(id, next);
        const heading = headingRefs.current.get(id);
        if (heading) heading.style.transform = `rotate(${next}deg)`;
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

  const pickStep = state.match.veto.find(
    (step) => step.map === state.match.mapName && step.action === 'pick',
  );
  const pickedTeam =
    pickStep?.team === 'a'
      ? state.teams.a
      : pickStep?.team === 'b'
        ? state.teams.b
        : null;
  const pickInfo = pickedTeam
    ? `Picked by ${pickedTeam.shortName}`
    : state.match.veto.some(
          (step) => step.map === state.match.mapName && step.action === 'decider',
        )
      ? 'Decider'
      : `Map ${state.match.mapNumber}`;

  return (
    <aside className="radar">
      <div className="radar-head">
        <span className="radar-playing">
          Playing on {state.match.mapDisplayName}
        </span>
        <span className="radar-pick">{pickInfo}</span>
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

        <div className="radar-layer" ref={layerRef}>
          {(state.grenades ?? []).map((grenade) => {
            const style = {
              '--x': grenade.x,
              '--y': grenade.y,
            } as CSSProperties;

            if (grenade.type === 'inferno') {
              const flames = grenade.flames ?? [];
              const area = fireArea(flames);
              if (!area) return null;
              return (
                <Fragment key={grenade.id}>
                  <span
                    className="radar-fire"
                    style={
                      {
                        '--x': area.x,
                        '--y': area.y,
                        '--w': area.width,
                        '--h': area.height,
                      } as CSSProperties
                    }
                  />
                  {flames.map((flame, index) => (
                    <span
                      key={`${grenade.id}-flame-${index}`}
                      className="radar-flame"
                      style={
                        {
                          '--x': flame.x,
                          '--y': flame.y,
                          '--s': FLAME_SCALES[index % FLAME_SCALES.length],
                        } as CSSProperties
                      }
                    />
                  ))}
                </Fragment>
              );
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
    </aside>
  );
});
