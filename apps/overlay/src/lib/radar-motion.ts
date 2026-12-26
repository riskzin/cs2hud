/*
 * Radar motion model: constant-velocity prediction with critically damped
 * error correction.
 *
 * GSI delivers radar positions with irregular arrival spacing - ~210 ms per
 * packet from live CS2, ~100 ms from the demo-lab replay - while the overlay
 * paints at 60-240 Hz. Replaying raw samples, or restarting a fixed-duration
 * ramp on every packet, makes markers pulse with the packet cadence: speed
 * changes at every snapshot, late packets stall or dead-reckon and snap back,
 * and stops glide on for a whole packet.
 *
 * Every tracked element keeps a velocity skeleton that is advanced on each
 * animation frame and re-anchored on every sample:
 *
 *   - the skeleton snaps to the newest sample; the discrepancy against where
 *     the element was being drawn is moved into an error offset drawn on top
 *     of the skeleton, so the visible position never jumps;
 *   - velocity is a time-based exponential moving average of per-sample finite
 *     differences: it converges in one packet at 4-5 Hz and is damped more at
 *     10 Hz, so arrival jitter and position noise do not become speed pulses;
 *   - the error offset relaxes to zero through a critically damped spring, so
 *     both drawn position and drawn velocity stay continuous across snapshots;
 *   - when samples stop arriving the skeleton coasts briefly (one packet
 *     interval plus margin) and then decays its velocity, so markers settle
 *     instead of running into walls;
 *   - physically implausible jumps (teleports, round resets, demo rewinds,
 *     map changes, long silences) snap straight to the new sample.
 *
 * Headings (degrees) are drawn by a critically damped spring chasing the
 * newest sample on the circle: flicks turn the arrow quickly without
 * overshooting, and slow aim adjustments stay smooth.
 *
 * The module is pure math with no DOM dependency, so it is unit tested under
 * apps/server/test through tsx.
 */

export interface MotionPose {
  /** Normalized radar coordinates (0..1). */
  x: number;
  /** Normalized radar coordinates (0..1). */
  y: number;
  /** Rendered heading in degrees [0..360), when the element has one. */
  heading?: number;
}

export interface MotionConfig {
  /**
   * Time constant of the critically damped error spring (ms). Smaller values
   * settle corrections faster and feel tighter; larger values smear them out.
   */
  correctionMs: number;
  /** Same time constant for the heading spring (ms). */
  headingCorrectionMs: number;
  /**
   * Time constant of the velocity estimate (ms). The per-sample EMA weight is
   * `1 - exp(-gap / velocityTauMs)`: a full packet at 4-5 Hz, damped at 10 Hz.
   */
  velocityTauMs: number;
  /** How long to coast on the last velocity after the newest sample (ms). */
  holdMs: number;
  /** Time constant of the velocity decay once coasting outlasts holdMs (ms). */
  coastDecayMs: number;
  /** A single-sample jump larger than this (normalized units) snaps. */
  snapDistance: number;
  /** A single-sample jump implying more speed than this (units/ms) snaps. */
  maxSpeed: number;
  /** Silence longer than this between samples (ms) snaps on the next one. */
  snapGapMs: number;
}

/** Player markers: slow relative to the map, never teleport mid-round. */
export const PLAYER_MOTION: MotionConfig = {
  correctionMs: 48,
  headingCorrectionMs: 26,
  velocityTauMs: 90,
  // Live CS2 GSI arrives every 204-224 ms; coasting must outlast a packet.
  holdMs: 300,
  coastDecayMs: 60,
  // 0.05 of the 300px radar is 15px; a sprinting player covers ~3px per packet.
  snapDistance: 0.05,
  // 0.18 normalized/s is >700 world units/s on every map (run speed is 250).
  maxSpeed: 0.18 / 1000,
  snapGapMs: 1100,
};

/** In-flight grenades: faster than players, still no warps. */
export const GRENADE_MOTION: MotionConfig = {
  correctionMs: 32,
  headingCorrectionMs: 26,
  velocityTauMs: 70,
  holdMs: 300,
  coastDecayMs: 50,
  // Grenades reach ~800 world units/s: ~0.2 normalized/s on the widest map.
  snapDistance: 0.12,
  maxSpeed: 0.8 / 1000,
  snapGapMs: 900,
};

export function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** Normalize degrees into [0, 360). */
export function normalizeDegrees(degrees: number): number {
  const wrapped = degrees % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}

/** Shortest signed turn from one heading to another, in [-180, 180). */
export function wrapDegrees(delta: number): number {
  let wrapped = (delta + 180) % 360;
  if (wrapped < 0) wrapped += 360;
  return wrapped - 180;
}

/**
 * Exact step of a critically damped spring relaxing `offset` and `velocity`
 * toward zero over `h` ms with natural frequency `omega` (1/ms). Stable for
 * arbitrarily large h.
 */
function relaxSpring(
  offset: number,
  velocity: number,
  omega: number,
  h: number,
): [offset: number, velocity: number] {
  const decay = Math.exp(-omega * h);
  const slope = velocity + omega * offset;
  return [
    (offset + slope * h) * decay,
    (velocity - omega * slope * h) * decay,
  ];
}

export class MotionTracker {
  private readonly config: MotionConfig;
  private started = false;
  private time = 0;

  // Velocity skeleton.
  private x = 0;
  private y = 0;
  private vx = 0;
  private vy = 0;

  // Critically damped error offset drawn on top of the skeleton.
  private ex = 0;
  private ey = 0;
  private evx = 0;
  private evy = 0;

  // Heading: newest sample plus a critically damped error offset (degrees,
  // degrees/ms).
  private hasHeading = false;
  private heading = 0;
  private headingError = 0;
  private headingErrorVelocity = 0;

  // Previous sample, for finite differences and teleport detection.
  private sampleTime = 0;
  private sampleX = 0;
  private sampleY = 0;

  constructor(config: MotionConfig = PLAYER_MOTION) {
    this.config = config;
  }

  /** True once a sample has been seen (and since reset). */
  get active(): boolean {
    return this.started;
  }

  /** True when the latest sample carried a heading. */
  get headingActive(): boolean {
    return this.started && this.hasHeading;
  }

  /** Time of the newest sample (ms, same clock as `sample`/`evaluate`). */
  get lastSampleAt(): number {
    return this.sampleTime;
  }

  /** Forget everything; the next sample snaps. */
  reset(): void {
    this.started = false;
    this.hasHeading = false;
  }

  /**
   * Feed a radar sample. Returns true when the tracker snapped (first sample,
   * teleport, rewind, long silence or `forceSnap`) instead of blending.
   */
  sample(
    time: number,
    x: number,
    y: number,
    heading?: number,
    forceSnap = false,
  ): boolean {
    const config = this.config;
    const rawX = clamp01(x);
    const rawY = clamp01(y);
    const rawHeading = heading === undefined ? undefined : normalizeDegrees(heading);

    if (!this.started) {
      this.anchor(time, rawX, rawY, rawHeading);
      return true;
    }

    // Bring the drawn state up to `time` first so the pose stays continuous.
    this.advance(Math.max(0, time - this.time), time);
    const gap = time - this.sampleTime;

    if (gap > 0) {
      const dx = rawX - this.sampleX;
      const dy = rawY - this.sampleY;
      const jump = Math.hypot(dx, dy);
      const teleported =
        forceSnap ||
        gap > config.snapGapMs ||
        jump > config.snapDistance ||
        jump / gap > config.maxSpeed;
      if (teleported) {
        this.anchor(time, rawX, rawY, rawHeading);
        return true;
      }

      // Position: anchor the skeleton on the sample, fold the prediction miss
      // into the error offset so the drawn position does not jump.
      const missX = rawX - this.x;
      const missY = rawY - this.y;
      const gain = 1 - Math.exp(-gap / config.velocityTauMs);
      this.vx += (gain * missX) / gap;
      this.vy += (gain * missY) / gap;
      this.x = rawX;
      this.y = rawY;
      this.ex -= missX;
      this.ey -= missY;

      // Heading: the arrow stays continuous by folding the target change into
      // the error offset; the spring then swings it around.
      if (rawHeading !== undefined) {
        if (this.hasHeading) {
          this.headingError += wrapDegrees(this.heading - rawHeading);
          this.heading = rawHeading;
        } else {
          this.hasHeading = true;
          this.heading = rawHeading;
          this.headingError = 0;
          this.headingErrorVelocity = 0;
        }
      } else {
        this.hasHeading = false;
      }

      this.sampleTime = time;
      this.sampleX = rawX;
      this.sampleY = rawY;
      return false;
    }

    // Duplicate or out-of-order timestamp: re-anchor rather than guess.
    this.anchor(time, rawX, rawY, rawHeading);
    return true;
  }

  /** Advance to `time` (ms) and return the pose to draw. */
  evaluate(time: number): MotionPose {
    if (time > this.time) this.advance(time - this.time, time);
    const pose: MotionPose = {
      x: clamp01(this.x + this.ex),
      y: clamp01(this.y + this.ey),
    };
    if (this.hasHeading) {
      pose.heading = normalizeDegrees(this.heading + this.headingError);
    }
    return pose;
  }

  private anchor(
    time: number,
    x: number,
    y: number,
    heading: number | undefined,
  ): void {
    this.started = true;
    this.time = time;
    this.x = x;
    this.y = y;
    this.vx = 0;
    this.vy = 0;
    this.ex = 0;
    this.ey = 0;
    this.evx = 0;
    this.evy = 0;
    this.sampleTime = time;
    this.sampleX = x;
    this.sampleY = y;
    this.hasHeading = heading !== undefined;
    this.heading = heading ?? 0;
    this.headingError = 0;
    this.headingErrorVelocity = 0;
  }

  private advance(dt: number, time: number): void {
    const config = this.config;

    // Skeleton: constant velocity until holdMs after the newest sample, then
    // exponential decay so a stalled feed settles instead of running away.
    const coastFrom = this.sampleTime + config.holdMs;
    const free = Math.max(
      0,
      Math.min(time, Math.max(this.time, coastFrom)) - this.time,
    );
    const coasting = Math.max(0, dt - free);
    let travel = free;
    let scale = 1;
    if (coasting > 0) {
      const decay = Math.exp(-coasting / config.coastDecayMs);
      travel += config.coastDecayMs * (1 - decay);
      scale = decay;
    }

    this.x += this.vx * travel;
    this.y += this.vy * travel;
    this.vx *= scale;
    this.vy *= scale;

    // Radar bounds act like walls: stop outward motion, let inward motion in.
    if (this.x <= 0) {
      this.x = 0;
      if (this.vx < 0) this.vx = 0;
    } else if (this.x >= 1) {
      this.x = 1;
      if (this.vx > 0) this.vx = 0;
    }
    if (this.y <= 0) {
      this.y = 0;
      if (this.vy < 0) this.vy = 0;
    } else if (this.y >= 1) {
      this.y = 1;
      if (this.vy > 0) this.vy = 0;
    }

    const omega = 1 / config.correctionMs;
    [this.ex, this.evx] = relaxSpring(this.ex, this.evx, omega, dt);
    [this.ey, this.evy] = relaxSpring(this.ey, this.evy, omega, dt);

    if (this.hasHeading) {
      const headingOmega = 1 / config.headingCorrectionMs;
      [this.headingError, this.headingErrorVelocity] = relaxSpring(
        this.headingError,
        this.headingErrorVelocity,
        headingOmega,
        dt,
      );
    }

    this.time = time;
  }
}
