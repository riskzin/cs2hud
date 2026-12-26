import {
  Fragment,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import type { HudState, TeamState, WorldGrenade } from '@chudhud/shared';
import { readableInk } from '@/lib/color';
import {
  GRENADE_MOTION,
  MotionTracker,
  PLAYER_MOTION,
} from '@/lib/radar-motion';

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

/* Marker motion lives in lib/radar-motion.ts: every marker, heading and
 * moving utility piece is predicted between snapshots and corrected through a
 * critically damped spring on the animation frame, so the overlay paints
 * continuously at refresh rate regardless of the GSI packet cadence. */
/* Marker transforms use the radar's CSS size variable so the motion pixels
 * always match the panel (the browser zoom on /radar scales the whole panel).
 * The fallback is only for environments that do not resolve the variable. */
const MARKER_RADAR_FALLBACK_SIZE = 300;
const BOMB_ID = '__bomb';

interface FireArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DrawnState {
  x: number;
  y: number;
  element: HTMLElement | null;
  headingElement: HTMLSpanElement | null;
  heading?: number;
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

/** The moving chip (`radar-nade`) drawn for a grenade, if it has one. */
function nadeIconFor(
  grenade: WorldGrenade,
): { slug: string; label: string } | null {
  if (grenade.type === 'inferno') return null;
  if (grenade.type === 'smoke' && !grenade.inFlight) return null;
  return GRENADE_ICONS[grenade.type] ?? null;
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

  const markerRefs = useRef(new Map<string, HTMLDivElement>());
  const headingRefs = useRef(new Map<string, HTMLSpanElement>());
  const nadeRefs = useRef(new Map<string, HTMLSpanElement>());
  const playerTrackers = useRef(new Map<string, MotionTracker>());
  const nadeTrackers = useRef(new Map<string, MotionTracker>());
  /** Last pose written to the DOM, per tracker id (players, bomb, utility). */
  const drawnPoses = useRef(new Map<string, DrawnState>());
  const lastMapRef = useRef(state.match.mapName);
  const lastRoundRef = useRef(state.round);
  const lastUpdatedAtRef = useRef(0);

  const [deadMarkers, setDeadMarkers] = useState<
    Array<{ id: string; team: TeamState; x: number; y: number }>
  >([]);
  const roundRef = useRef(state.round);
  const lastAlivePositions = useRef(
    new Map<string, { x: number; y: number }>(),
  );

  // Keep an X at the death spot for the rest of the round, even if GSI stops
  // listing that player. Runs before the snapshot effect below so the tracker's
  // last drawn pose is still available when the marker freezes.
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
        // Freeze where the marker was last drawn rather than at the newest
        // raw snapshot position, so the X appears exactly on the marker.
        if (next.has(player.steamId)) continue;
        const spot =
          drawnPoses.current.get(player.steamId) ??
          lastAlive.get(player.steamId);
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

  // Feed each snapshot into the motion trackers. Round/map changes, rewinds
  // and long silences snap; everything else is blended by the tracker.
  //
  // `prefers-reduced-motion` is deliberately NOT a snap trigger: Windows
  // gaming PCs often disable animation effects, which Electron reports as
  // `reduce` at page load. Snapping each GSI snapshot (~5 Hz) made markers,
  // bomb and in-flight grenades teleport four times a second. Radar tracking
  // is functional position data, not decoration, so it always interpolates;
  // CSS transitions/animations still honour reduced motion.
  useEffect(() => {
    const now = performance.now();
    const mapChanged = lastMapRef.current !== state.match.mapName;
    const roundChanged = lastRoundRef.current !== state.round;
    const rewound =
      lastUpdatedAtRef.current > 0 &&
      state.updatedAt < lastUpdatedAtRef.current;
    const snap = mapChanged || roundChanged || rewound;
    lastMapRef.current = state.match.mapName;
    lastRoundRef.current = state.round;
    lastUpdatedAtRef.current = state.updatedAt;

    const activePlayers = new Set<string>();
    for (const { player } of entries) {
      // Dead markers are frozen separately; only live markers move.
      if (!player.radar || !player.alive) continue;
      const id = player.steamId;
      activePlayers.add(id);
      let tracker = playerTrackers.current.get(id);
      if (!tracker) {
        tracker = new MotionTracker(PLAYER_MOTION);
        playerTrackers.current.set(id, tracker);
      }
      tracker.sample(now, player.radar.x, player.radar.y, player.radar.angle, snap);
    }

    if (state.bomb.state === 'planted' && state.bomb.radar) {
      activePlayers.add(BOMB_ID);
      let tracker = playerTrackers.current.get(BOMB_ID);
      if (!tracker) {
        tracker = new MotionTracker(PLAYER_MOTION);
        playerTrackers.current.set(BOMB_ID, tracker);
      }
      tracker.sample(now, state.bomb.radar.x, state.bomb.radar.y, undefined, snap);
    }

    for (const id of [...playerTrackers.current.keys()]) {
      if (activePlayers.has(id)) continue;
      playerTrackers.current.delete(id);
      drawnPoses.current.delete(id);
      markerRefs.current.delete(id);
      headingRefs.current.delete(id);
    }

    // In-flight grenades follow the same model so their chips glide between
    // packets instead of hopping with the snapshot cadence.
    const activeNades = new Set<string>();
    for (const grenade of state.grenades ?? []) {
      if (!nadeIconFor(grenade)) continue;
      activeNades.add(grenade.id);
      let tracker = nadeTrackers.current.get(grenade.id);
      if (!tracker) {
        tracker = new MotionTracker(GRENADE_MOTION);
        nadeTrackers.current.set(grenade.id, tracker);
      }
      tracker.sample(now, grenade.x, grenade.y, undefined, snap);
    }

    for (const id of [...nadeTrackers.current.keys()]) {
      if (activeNades.has(id)) continue;
      nadeTrackers.current.delete(id);
      drawnPoses.current.delete(id);
      // The tracker writes an inline transform React does not own; clear it so
      // a node reused by a settled smoke/fire element cannot keep it.
      const element = nadeRefs.current.get(id);
      if (element) element.style.transform = '';
      nadeRefs.current.delete(id);
    }
  }, [
    entries,
    state.updatedAt,
    state.bomb.state,
    state.bomb.radar,
    state.grenades,
    state.match.mapName,
    state.round,
  ]);

  // Drive markers, headings and in-flight utility on every animation frame.
  useEffect(() => {
    let frame = 0;

    const draw = (
      time: number,
      trackers: Map<string, MotionTracker>,
      refs: Map<string, HTMLElement>,
      headings?: Map<string, HTMLSpanElement>,
    ) => {
      for (const [id, tracker] of trackers) {
        const pose = tracker.evaluate(time);
        const drawn = drawnPoses.current.get(id);
        const element = refs.get(id) ?? null;
        const headingElement = headings?.get(id) ?? null;

        const moved =
          !drawn ||
          drawn.x !== pose.x ||
          drawn.y !== pose.y ||
          drawn.element !== element;
        if (moved && element) {
          const sizeVar = `var(--radar-size, ${MARKER_RADAR_FALLBACK_SIZE}px)`;
          element.style.transform = `translate3d(calc(${pose.x} * ${sizeVar}), calc(${pose.y} * ${sizeVar}), 0)`;
        }

        const turned =
          headingElement !== null &&
          pose.heading !== undefined &&
          (!drawn ||
            drawn.headingElement !== headingElement ||
            drawn.heading !== pose.heading);
        if (turned && headingElement && pose.heading !== undefined) {
          headingElement.style.transform = `rotate(${pose.heading}deg)`;
        }

        if (!drawn || moved || turned) {
          drawnPoses.current.set(id, {
            x: pose.x,
            y: pose.y,
            element,
            headingElement,
            heading: pose.heading,
          });
        }
      }
    };

    const animate = (time: number) => {
      draw(time, playerTrackers.current, markerRefs.current, headingRefs.current);
      draw(time, nadeTrackers.current, nadeRefs.current);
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
            // A distinct key from the in-flight chip forces a fresh element so
            // the tracker's inline transform can never stick to the cloud.
            if (grenade.type === 'smoke' && !grenade.inFlight) {
              return (
                <span
                  key={`${grenade.id}:smoke`}
                  className="radar-smoke"
                  style={style}
                />
              );
            }

            const nade = nadeIconFor(grenade);
            if (!nade) return null;

            return (
              <span
                key={`${grenade.id}:nade`}
                className="radar-nade"
                style={
                  {
                    ...style,
                    '--team': colorFor(grenade.side),
                  } as CSSProperties
                }
                title={nade.label}
                ref={(element) => {
                  if (element) nadeRefs.current.set(grenade.id, element);
                  else nadeRefs.current.delete(grenade.id);
                }}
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
                if (element) markerRefs.current.set(BOMB_ID, element);
                else markerRefs.current.delete(BOMB_ID);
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
