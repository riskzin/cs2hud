import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  GRENADE_MOTION,
  MotionTracker,
  PLAYER_MOTION,
  clamp01,
  normalizeDegrees,
  wrapDegrees,
} from '../../overlay/src/lib/radar-motion';

const FRAME_MS = 1000 / 60;
/** 0.00005 normalized units/ms = 15px/s on the 300px radar. */
const VX = 0.00005;

describe('radar motion helpers', () => {
  it('wraps and normalizes headings', () => {
    assert.equal(wrapDegrees(10 - 350), 20);
    assert.equal(wrapDegrees(350 - 10), -20);
    assert.equal(wrapDegrees(190), -170);
    assert.equal(wrapDegrees(-190), 170);
    assert.equal(normalizeDegrees(-10), 350);
    assert.equal(normalizeDegrees(720), 0);
    assert.equal(clamp01(-0.5), 0);
    assert.equal(clamp01(1.5), 1);
  });
});

describe('MotionTracker', () => {
  it('snaps on the first sample and holds without new samples', () => {
    const tracker = new MotionTracker();
    assert.equal(tracker.active, false);
    assert.equal(tracker.sample(1000, 0.4, 0.6, 90), true);
    assert.equal(tracker.active, true);
    assert.equal(tracker.headingActive, true);
    assert.deepEqual(tracker.evaluate(1000), { x: 0.4, y: 0.6, heading: 90 });
    assert.deepEqual(tracker.evaluate(1500), { x: 0.4, y: 0.6, heading: 90 });
  });

  it('tracks constant velocity with no steady-state lag and uniform frame steps', () => {
    const tracker = new MotionTracker();
    let next = 0;
    let last: number | undefined;
    let at1200 = 0;
    const steps: number[] = [];

    for (let frame = 0; frame <= 90; frame += 1) {
      const time = frame * FRAME_MS;
      while (next <= 12 && next * 100 <= time) {
        tracker.sample(next * 100, 0.1 + VX * next * 100, 0.5, 0);
        next += 1;
      }
      const pose = tracker.evaluate(time);
      if (time >= 900 && last !== undefined) steps.push(pose.x - last);
      last = pose.x;
      if (Math.abs(time - 1200) < FRAME_MS / 2) at1200 = pose.x;
    }

    // No trailing average: the marker sits on the true trajectory.
    assert.ok(Math.abs(at1200 - (0.1 + VX * 1200)) < 1e-5);
    // No speed pulsing at the 100 ms packet cadence.
    const min = Math.min(...steps);
    const max = Math.max(...steps);
    assert.ok(min > 0);
    assert.ok(max / min < 1.01, `frame steps should be uniform, ratio ${max / min}`);
  });

  it('keeps the drawn position continuous when a sample changes direction', () => {
    const tracker = new MotionTracker();
    for (let k = 0; k <= 4; k += 1) {
      tracker.sample(k * 100, 0.2 + VX * k * 100, 0.5, 0);
    }
    const before = tracker.evaluate(500 - 1e-6);
    assert.equal(tracker.sample(500, 0.225, 0.504, 0), false);
    const after = tracker.evaluate(500);
    assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < 1e-6);

    for (let k = 6; k <= 14; k += 1) {
      tracker.sample(k * 100, 0.225, 0.504 + 0.00004 * (k - 5) * 100, 0);
    }
    const settled = tracker.evaluate(1400);
    assert.ok(Math.abs(settled.x - 0.225) < 1e-4);
    assert.ok(Math.abs(settled.y - (0.504 + 0.00004 * 900)) < 1e-4);
  });

  it('overshoots a stop by at most one packet and settles back', () => {
    const tracker = new MotionTracker();
    const stopX = 0.1 + VX * 500;
    let next = 0;
    let maxX = 0;

    for (let frame = 0; frame <= 96; frame += 1) {
      const time = frame * FRAME_MS;
      while (next <= 12 && next * 100 <= time) {
        tracker.sample(next * 100, next <= 5 ? 0.1 + VX * next * 100 : stopX, 0.5, 0);
        next += 1;
      }
      const pose = tracker.evaluate(time);
      if (time >= 600) maxX = Math.max(maxX, pose.x);
    }

    assert.ok(maxX - stopX <= VX * 100 + 1e-6);
    assert.ok(maxX - stopX > 0.001, 'should predict through the last moving packet');
    assert.ok(Math.abs(tracker.evaluate(1200).x - stopX) < 1e-4);
  });

  it('coasts briefly and settles when samples stop arriving', () => {
    const tracker = new MotionTracker();
    for (let k = 0; k <= 5; k += 1) {
      tracker.sample(k * 100, 0.1 + VX * k * 100, 0.5, 0);
    }
    const lastX = 0.1 + VX * 500;
    const coasted = tracker.evaluate(1500).x - lastX;
    const limit = VX * (PLAYER_MOTION.holdMs + PLAYER_MOTION.coastDecayMs);
    assert.ok(coasted > 0);
    assert.ok(coasted <= limit + 1e-6, `coasted ${coasted}, limit ${limit}`);
    const later = tracker.evaluate(3500).x;
    assert.ok(Math.abs(later - tracker.evaluate(3500).x) < 1e-9);
    assert.ok(Math.abs(later - (lastX + coasted)) < 1e-6);
  });

  it('snaps on teleports, implausible jumps, forced resets, long silences and rewinds', () => {
    // Teleport: a jump larger than snapDistance lands immediately.
    const teleport = new MotionTracker();
    for (let k = 0; k <= 4; k += 1) {
      teleport.sample(k * 100, 0.2 + VX * k * 100, 0.5, 0);
    }
    assert.equal(teleport.sample(500, 0.6, 0.5, 0), true);
    assert.deepEqual(teleport.evaluate(500), { x: 0.6, y: 0.5, heading: 0 });

    // Implausible speed: 0.03 in 50 ms is 0.6/s, far beyond a player.
    const fast = new MotionTracker();
    fast.sample(0, 0.2, 0.5);
    assert.equal(fast.sample(50, 0.23, 0.5), true);
    assert.equal(fast.evaluate(50).x, 0.23);

    // Plausible movement is blended, not snapped.
    const normal = new MotionTracker();
    normal.sample(0, 0.2, 0.5);
    assert.equal(normal.sample(100, 0.205, 0.5), false);
    assert.equal(normal.evaluate(100).x, 0.2);

    // Forced reset (round change, map change, rewind).
    assert.equal(normal.sample(200, 0.21, 0.5, undefined, true), true);
    assert.equal(normal.evaluate(200).x, 0.21);

    // Long silence re-anchors on the next sample.
    const silent = new MotionTracker();
    silent.sample(0, 0.2, 0.5);
    assert.equal(silent.sample(PLAYER_MOTION.snapGapMs + 1, 0.205, 0.5), true);
    assert.equal(silent.evaluate(PLAYER_MOTION.snapGapMs + 1).x, 0.205);

    // Out-of-order timestamps and reset() snap.
    const rewind = new MotionTracker();
    rewind.sample(1000, 0.2, 0.5);
    assert.equal(rewind.sample(900, 0.21, 0.5), true);
    rewind.reset();
    assert.equal(rewind.active, false);
    assert.equal(rewind.sample(2000, 0.7, 0.7), true);
    assert.equal(rewind.evaluate(2000).x, 0.7);
  });

  it('clamps to the radar bounds and stops outward velocity at the wall', () => {
    const tracker = new MotionTracker();
    for (let k = 0; k <= 10; k += 1) {
      tracker.sample(k * 100, 0.98 + k * 0.004, 0.5, 0);
    }
    const pose = tracker.evaluate(3000);
    assert.ok(pose.x <= 1);
    assert.ok(pose.x >= 0.999);

    const low = new MotionTracker();
    low.sample(0, -0.4, 1.4);
    assert.deepEqual(low.evaluate(0), { x: 0, y: 1 });
  });

  it('eases headings around the circle without jumps, reversals or overshoot', () => {
    const tracker = new MotionTracker();
    tracker.sample(0, 0.5, 0.5, 350);
    assert.equal(tracker.sample(100, 0.5, 0.5, 10), false);

    const start = tracker.evaluate(100).heading;
    assert.ok(start !== undefined && Math.abs(wrapDegrees(start - 350)) < 0.01);

    let previous = start;
    for (let time = 100; time <= 500; time += FRAME_MS) {
      const heading = tracker.evaluate(time).heading;
      assert.ok(heading !== undefined);
      const step = wrapDegrees(heading - previous);
      assert.ok(step >= -0.01, `heading reversed by ${step}deg`);
      assert.ok(step < 10, `heading jumped ${step}deg in one frame`);
      previous = heading;
    }
    const end = tracker.evaluate(500).heading;
    assert.ok(end !== undefined && Math.abs(wrapDegrees(end - 10)) < 0.05);

    // A sample without a heading drops the arrow.
    tracker.sample(600, 0.5, 0.5, undefined);
    assert.equal(tracker.evaluate(600).heading, undefined);
    assert.equal(tracker.headingActive, false);
  });

  it('snaps the heading on a teleport instead of spinning around', () => {
    const tracker = new MotionTracker();
    tracker.sample(0, 0.2, 0.5, 350);
    assert.equal(tracker.sample(100, 0.8, 0.5, 90), true);
    assert.equal(tracker.evaluate(100).heading, 90);
  });

  it('lets fast grenades fly while players snap on the same jump', () => {
    const grenade = new MotionTracker(GRENADE_MOTION);
    grenade.sample(0, 0.2, 0.5);
    // 0.04 in 210 ms = 0.19/s: a sprinting player cannot do this, a grenade can.
    assert.equal(grenade.sample(210, 0.24, 0.5), false);
    assert.equal(grenade.evaluate(210).x, 0.2);

    const player = new MotionTracker(PLAYER_MOTION);
    player.sample(0, 0.2, 0.5);
    assert.equal(player.sample(210, 0.24, 0.5), true);
    assert.equal(player.evaluate(210).x, 0.24);
  });
});
